import { randomUUID } from "node:crypto";
import { and, count, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { type Tx, withTenant } from "@/db/rls";
import { auditLog, file, knowledgeBase, knowledgeDocument } from "@/db/schema";
import { type AuditAction, auditInTransaction } from "@/lib/audit";
import { deleteFileRows, openFile, removeStoredObjects, uploadFile } from "@/lib/files";
import { getEnv } from "@/lib/env";
import { type KnowledgeActor, removeDocumentFile, requireBase } from "@/lib/knowledge/base-store";
import { listChunks } from "@/lib/knowledge/chunk-store";
import {
  DAILY_DOCUMENT_LIMIT,
  planLimitReached,
  requireKnowledgeLimits,
} from "@/lib/knowledge/limits";
import { enqueueIngest } from "@/lib/knowledge/queue";
import { notFound, TenantRuleError } from "@/lib/tenant/errors";

/** Leitor e escritor de `knowledge_document`. Toda query roda em `withTenant`. */

export const DOCUMENTS_PAGE = 20;

/** Os tipos que a base lê: os de `/api/files`, menos imagem. */
export const KNOWLEDGE_MIMES = ["text/plain", "text/csv", "application/json", "application/pdf"];

export const DOCUMENT_OWNER_TYPE = "knowledge_document";

/** As colunas que saem para a tela: o texto digitado só sai pela rota do original. */
const summary = {
  id: knowledgeDocument.id,
  baseId: knowledgeDocument.baseId,
  source: knowledgeDocument.source,
  title: knowledgeDocument.title,
  status: knowledgeDocument.status,
  errorCode: knowledgeDocument.errorCode,
  chars: knowledgeDocument.chars,
  chunks: knowledgeDocument.chunks,
  piiFlags: knowledgeDocument.piiFlags,
  piiConfirmedAt: knowledgeDocument.piiConfirmedAt,
  createdAt: knowledgeDocument.createdAt,
  processedAt: knowledgeDocument.processedAt,
};

const audit = (
  tx: Tx,
  action: AuditAction,
  tenantId: string,
  documentId: string,
  actor: KnowledgeActor,
) =>
  auditInTransaction(tx, action, {
    actor: { id: actor.userId },
    tenantId,
    target: { type: "knowledge_document", id: documentId },
    ip: actor.ip,
  });

/** Uma contagem de documentos por vez em cada organização: é o que faz o teto valer. */
const lockDocuments = (tx: Tx, tenantId: string) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`knowledge:documents:${tenantId}`}, 0))`,
  );

/**
 * Preparações pedidas hoje (UTC). Conta a auditoria, e não os documentos: apagar e reenviar não zera
 * o teto.
 */
async function assertDailyRoom(tx: Tx) {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const [used] = await tx
    .select({ total: count() })
    .from(auditLog)
    .where(
      and(
        inArray(auditLog.action, ["knowledge.document_added", "knowledge.document_retried"]),
        gte(auditLog.createdAt, today),
      ),
    );

  if ((used?.total ?? 0) >= DAILY_DOCUMENT_LIMIT) {
    throw new TenantRuleError(
      429,
      "KNOWLEDGE_DAILY_LIMIT",
      `Sua organização já preparou ${DAILY_DOCUMENT_LIMIT} documentos hoje. Tente amanhã.`,
    );
  }
}

async function assertRoom(tx: Tx, limit: number) {
  const [used] = await tx.select({ total: count() }).from(knowledgeDocument);
  if ((used?.total ?? 0) >= limit) throw planLimitReached(limit, "documentos na base de conhecimento");

  await assertDailyRoom(tx);
}

type NewDocument = Pick<
  typeof knowledgeDocument.$inferInsert,
  "id" | "source" | "fileId" | "sourceText" | "title"
>;

async function insertDocument(
  tenantId: string,
  baseId: string,
  limit: number,
  values: NewDocument,
  actor: KnowledgeActor,
) {
  return withTenant(tenantId, async (tx) => {
    await lockDocuments(tx, tenantId);
    await requireBase(tx, baseId, { lock: true });
    await assertRoom(tx, limit);

    const [created] = await tx
      .insert(knowledgeDocument)
      .values({ ...values, tenantId, baseId, createdBy: actor.userId })
      .returning(summary);
    if (!created) throw new Error("knowledge_document não foi criado");
    await tx
      .update(knowledgeBase)
      .set({ documents: sql`${knowledgeBase.documents} + 1` })
      .where(eq(knowledgeBase.id, baseId));
    await audit(tx, "knowledge.document_added", tenantId, created.id, actor);

    return created;
  });
}

export async function createTextDocument(
  tenantId: string,
  baseId: string,
  { title, text }: { title: string; text: string },
  actor: KnowledgeActor,
) {
  const limits = await requireKnowledgeLimits(tenantId);
  const max = getEnv().KNOWLEDGE_MAX_DOC_CHARS;
  if (text.length > max) {
    throw new TenantRuleError(400, "TOO_LONG", `O texto passa de ${max} caracteres.`);
  }

  const document = await insertDocument(
    tenantId,
    baseId,
    limits.documents,
    // O NUL é o único caractere que o Postgres recusa em texto.
    { source: "text", title, sourceText: text.replaceAll("\u0000", "") },
    actor,
  );
  await enqueueIngest(tenantId, document.id);

  return document;
}

export async function createFileDocument(
  tenantId: string,
  baseId: string,
  input: { title: string; name: string; mime: string; content: Buffer },
  actor: KnowledgeActor,
) {
  const limits = await requireKnowledgeLimits(tenantId);
  if (!KNOWLEDGE_MIMES.includes(input.mime)) {
    throw new TenantRuleError(
      415,
      "UNSUPPORTED_FILE_TYPE",
      "A base lê texto, CSV, JSON e PDF.",
    );
  }
  // Antes de guardar o arquivo; o teto vale de verdade na transação de `insertDocument`.
  await withTenant(tenantId, async (tx) => {
    await requireBase(tx, baseId);
    await assertRoom(tx, limits.documents);
  });

  const id = randomUUID();
  const stored = await uploadFile({
    tenantId,
    userId: actor.userId,
    name: input.name,
    mime: input.mime,
    content: input.content,
    ownerType: DOCUMENT_OWNER_TYPE,
    ownerId: id,
    ip: actor.ip,
  });

  try {
    const document = await insertDocument(
      tenantId,
      baseId,
      limits.documents,
      { id, source: "file", title: input.title, fileId: stored.id },
      actor,
    );
    await enqueueIngest(tenantId, document.id);

    return document;
  } catch (error) {
    await removeDocumentFile(tenantId, stored.id, actor);
    throw error;
  }
}

/** Documentos da organização: a conta que o limite do plano confere. */
export async function countDocuments(tenantId: string) {
  const [used] = await withTenant(tenantId, (tx) =>
    tx.select({ total: count() }).from(knowledgeDocument),
  );

  return used?.total ?? 0;
}

export function listDocuments(tenantId: string, baseId: string, page = 1) {
  return withTenant(tenantId, async (tx) => {
    await requireBase(tx, baseId);
    const where = eq(knowledgeDocument.baseId, baseId);
    const documents = await tx
      .select(summary)
      .from(knowledgeDocument)
      .where(where)
      .orderBy(desc(knowledgeDocument.createdAt), desc(knowledgeDocument.id))
      .limit(DOCUMENTS_PAGE)
      .offset((page - 1) * DOCUMENTS_PAGE);
    const [total] = await tx.select({ total: count() }).from(knowledgeDocument).where(where);

    return { documents, total: total?.total ?? 0 };
  });
}

async function requireDocument(tx: Tx, id: string, { lock = false } = {}) {
  const query = tx.select().from(knowledgeDocument).where(eq(knowledgeDocument.id, id));
  const [document] = await (lock ? query.for("update") : query);
  if (!document) throw notFound("Documento não encontrado.");

  return document;
}

export function getDocument(tenantId: string, id: string, page = 1) {
  return withTenant(tenantId, async (tx) => {
    const [document] = await tx.select(summary).from(knowledgeDocument).where(eq(knowledgeDocument.id, id));
    if (!document) throw notFound("Documento não encontrado.");

    return { document, ...(await listChunks(tx, id, page)) };
  });
}

/** Os títulos dos documentos citados por uma busca, na mesma transação dela. */
export async function documentTitles(tx: Tx, ids: string[]) {
  if (ids.length === 0) return new Map<string, string>();
  const rows = await tx
    .select({ id: knowledgeDocument.id, title: knowledgeDocument.title })
    .from(knowledgeDocument)
    .where(inArray(knowledgeDocument.id, ids));

  return new Map(rows.map((row) => [row.id, row.title]));
}

/** O original: o arquivo do armazenamento, ou o texto digitado. */
export async function openOriginal(tenantId: string, id: string) {
  const document = await withTenant(tenantId, (tx) => requireDocument(tx, id));
  if (document.source === "text") {
    return { document, text: document.sourceText ?? "", file: null };
  }
  if (!document.fileId) throw notFound("Arquivo não encontrado.");

  return { document, text: null, file: await openFile(tenantId, document.fileId) };
}

/** Vale também em `read_only`: apagar nunca é barrado. */
export async function deleteDocument(tenantId: string, id: string, actor: KnowledgeActor) {
  const keys = await withTenant(tenantId, async (tx) => {
    const found = await requireDocument(tx, id);
    // A base é travada antes do documento, na mesma ordem da preparação.
    await requireBase(tx, found.baseId, { lock: true });
    const [document] = await tx
      .delete(knowledgeDocument)
      .where(eq(knowledgeDocument.id, id))
      .returning();
    if (!document) throw notFound("Documento não encontrado.");

    await tx
      .update(knowledgeBase)
      .set({
        documents: sql`greatest(${knowledgeBase.documents} - 1, 0)`,
        chunks: sql`greatest(${knowledgeBase.chunks} - ${document.chunks}, 0)`,
        chars: sql`greatest(${knowledgeBase.chars} - ${document.chars}, 0)`,
      })
      .where(eq(knowledgeBase.id, document.baseId));
    await audit(tx, "knowledge.document_deleted", tenantId, id, actor);

    return deleteFileRows(tx, tenantId, document.fileId ? [document.fileId] : [], actor);
  });

  await removeStoredObjects(keys);
}

export async function retryDocument(tenantId: string, id: string, actor: KnowledgeActor) {
  await requireKnowledgeLimits(tenantId);
  await withTenant(tenantId, async (tx) => {
    await lockDocuments(tx, tenantId);
    const document = await requireDocument(tx, id, { lock: true });
    if (document.status !== "failed" && document.status !== "pending") {
      throw new TenantRuleError(409, "KNOWLEDGE_NOT_RETRYABLE", "Este documento não precisa ser refeito.");
    }
    await assertDailyRoom(tx);
    await tx
      .update(knowledgeDocument)
      .set({ status: "pending", errorCode: null, attempts: 0 })
      .where(eq(knowledgeDocument.id, id));
    await audit(tx, "knowledge.document_retried", tenantId, id, actor);
  });
  await enqueueIngest(tenantId, id);
}

/** Libera um documento com sinal de dado pessoal para as respostas a clientes, um por vez. */
export async function confirmPii(tenantId: string, id: string, actor: KnowledgeActor) {
  await withTenant(tenantId, async (tx) => {
    const document = await requireDocument(tx, id, { lock: true });
    if (document.status !== "ready" || document.piiFlags.length === 0) {
      throw new TenantRuleError(
        409,
        "KNOWLEDGE_NOTHING_TO_CONFIRM",
        "Este documento não tem sinal de dado pessoal a confirmar.",
      );
    }
    if (document.piiConfirmedAt) return;

    await tx
      .update(knowledgeDocument)
      .set({ piiConfirmedAt: new Date(), piiConfirmedBy: actor.userId })
      .where(eq(knowledgeDocument.id, id));
    await audit(tx, "knowledge.pii_confirmed", tenantId, id, actor);
  });
}

/** Dados do arquivo de um documento, para quem prepara o texto. */
export function documentFile(tenantId: string, fileId: string) {
  return withTenant(tenantId, async (tx) => {
    const [row] = await tx.select().from(file).where(eq(file.id, fileId));
    return row ?? null;
  });
}
