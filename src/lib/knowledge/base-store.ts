import { and, asc, count, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { logError } from "@/api/log";
import { isUniqueViolation } from "@/db/errors";
import { type Tx, withTenant } from "@/db/rls";
import { knowledgeBase, knowledgeDocument } from "@/db/schema";
import type { KnowledgeAudience } from "@/db/schema/knowledge";
import { listCatalog } from "@/lib/ai/catalog";
import { KNOWLEDGE_DIMENSIONS } from "@/lib/ai/constants";
import { findAiProvider } from "@/lib/ai/registry";
import { modelRef } from "@/lib/ai/resolve";
import { auditInTransaction } from "@/lib/audit";
import { deleteFile, deleteFileRows, removeStoredObjects } from "@/lib/files";
import { planLimitReached, requireKnowledgeLimits } from "@/lib/knowledge/limits";
import { notFound, TenantRuleError } from "@/lib/tenant/errors";

/** Leitor e escritor de `knowledge_base`. Toda query roda em `withTenant`. */

export type KnowledgeActor = { userId: string; ip?: string | null };

export async function requireBase(tx: Tx, id: string, { lock = false } = {}) {
  const query = tx.select().from(knowledgeBase).where(eq(knowledgeBase.id, id));
  const [base] = await (lock ? query.for("update") : query);
  if (!base) throw notFound("Base não encontrada.");

  return base;
}

/** Modelos do catálogo que uma base aceita: de vetores, ligado, 1536 dimensões e com provedor. */
export async function embeddingOptions() {
  return (await listCatalog())
    .filter(
      (model) =>
        model.enabled &&
        model.kind === "embedding" &&
        model.dimensions === KNOWLEDGE_DIMENSIONS &&
        findAiProvider(model.provider)?.createEmbeddingModel,
    )
    .map((model) => ({ ref: modelRef(model), label: model.label }));
}

const nameTaken = () =>
  new TenantRuleError(409, "KNOWLEDGE_BASE_EXISTS", "Já existe uma base com este nome.");

/** As bases, com quantos documentos estão sinalizados e sem confirmação. */
export function listBases(tenantId: string) {
  return withTenant(tenantId, async (tx) => {
    const bases = await tx.select().from(knowledgeBase).orderBy(asc(knowledgeBase.name));
    const flagged = await tx
      .select({ baseId: knowledgeDocument.baseId, total: count() })
      .from(knowledgeDocument)
      .where(
        and(
          sql`cardinality(${knowledgeDocument.piiFlags}) > 0`,
          isNull(knowledgeDocument.piiConfirmedAt),
        ),
      )
      .groupBy(knowledgeDocument.baseId);
    const byBase = new Map(flagged.map((row) => [row.baseId, row.total]));

    return bases.map((base) => ({ ...base, flagged: byBase.get(base.id) ?? 0 }));
  });
}

/**
 * As bases que uma busca pode ler. `"all"`: todas da organização; lista vazia: nenhuma. Em busca
 * externa, só as que respondem a clientes. O RLS tira o id de outra organização.
 */
export function searchableBases(
  tenantId: string,
  ids: "all" | readonly string[],
  audience: KnowledgeAudience,
) {
  if (ids !== "all" && ids.length === 0) return Promise.resolve([]);

  return withTenant(tenantId, (tx) =>
    tx
      .select({
        id: knowledgeBase.id,
        name: knowledgeBase.name,
        embeddingModelRef: knowledgeBase.embeddingModelRef,
        chunks: knowledgeBase.chunks,
        updatedAt: knowledgeBase.updatedAt,
      })
      .from(knowledgeBase)
      .where(
        and(
          ids === "all" ? undefined : inArray(knowledgeBase.id, [...ids]),
          audience === "external" ? eq(knowledgeBase.audience, "external") : undefined,
        ),
      ),
  );
}

/** Dentro da transação da consulta: quais destas bases ainda respondem a clientes. */
export async function stillExternal(tx: Tx, ids: string[]) {
  const rows = await tx
    .select({ id: knowledgeBase.id })
    .from(knowledgeBase)
    .where(and(inArray(knowledgeBase.id, ids), eq(knowledgeBase.audience, "external")));

  return new Set(rows.map((row) => row.id));
}

export function getBase(tenantId: string, id: string) {
  return withTenant(tenantId, async (tx) => {
    const base = await requireBase(tx, id);
    const flaggedDocuments = await tx
      .select({ id: knowledgeDocument.id, title: knowledgeDocument.title })
      .from(knowledgeDocument)
      .where(
        and(
          eq(knowledgeDocument.baseId, id),
          sql`cardinality(${knowledgeDocument.piiFlags}) > 0`,
          isNull(knowledgeDocument.piiConfirmedAt),
        ),
      )
      .orderBy(asc(knowledgeDocument.title));

    return { base, flaggedDocuments };
  });
}

export type BaseInput = {
  name: string;
  description: string;
  audience: KnowledgeAudience;
  embeddingModelRef: string;
};

export async function createBase(tenantId: string, input: BaseInput, actor: KnowledgeActor) {
  const limits = await requireKnowledgeLimits(tenantId);
  if (!(await embeddingOptions()).some((option) => option.ref === input.embeddingModelRef)) {
    throw new TenantRuleError(400, "KNOWLEDGE_MODEL_INVALID", "Escolha um modelo de vetores disponível.");
  }

  try {
    return await withTenant(tenantId, async (tx) => {
      // Duas criações simultâneas não passam juntas pela última vaga.
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`knowledge:bases:${tenantId}`}, 0))`,
      );
      const [used] = await tx.select({ total: count() }).from(knowledgeBase);
      if ((used?.total ?? 0) >= limits.bases) {
        throw planLimitReached(limits.bases, "bases de conhecimento");
      }

      const [created] = await tx
        .insert(knowledgeBase)
        .values({ tenantId, ...input, createdBy: actor.userId })
        .returning();
      if (!created) throw new Error("knowledge_base não foi criada");
      await auditInTransaction(tx, "knowledge.base_created", {
        actor: { id: actor.userId },
        tenantId,
        target: { type: "knowledge_base", id: created.id },
        metadata: { audience: created.audience },
        ip: actor.ip,
      });

      return created;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw nameTaken();
    throw error;
  }
}

/** O modelo de vetores não muda aqui: a troca é um trabalho à parte (KB3). */
export async function updateBase(
  tenantId: string,
  id: string,
  changes: Partial<Omit<BaseInput, "embeddingModelRef">>,
  actor: KnowledgeActor,
  { identityConfirmed = false } = {},
) {
  try {
    return await withTenant(tenantId, async (tx) => {
      const current = await requireBase(tx, id, { lock: true });
      const opening = changes.audience === "external" && current.audience !== "external";
      if (opening && !identityConfirmed) {
        throw new TenantRuleError(
          403,
          "IDENTITY_REQUIRED",
          "Confirme com a sua senha para a base responder a clientes.",
        );
      }
      // `update().set({})` não tem o que gravar.
      if (Object.values(changes).every((value) => value === undefined)) return current;
      const [updated] = await tx
        .update(knowledgeBase)
        .set(changes)
        .where(eq(knowledgeBase.id, id))
        .returning();
      if (!updated) throw notFound("Base não encontrada.");
      await auditInTransaction(tx, "knowledge.base_updated", {
        actor: { id: actor.userId },
        tenantId,
        target: { type: "knowledge_base", id },
        metadata: { audience: updated.audience, audienceChanged: current.audience !== updated.audience },
        ip: actor.ip,
      });

      return updated;
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw nameTaken();
    throw error;
  }
}

/** Desfaz o upload de um documento que não chegou a ser criado. Falha fica no log. */
export async function removeDocumentFile(tenantId: string, fileId: string, actor: KnowledgeActor) {
  await deleteFile(tenantId, fileId, actor).catch((error) =>
    logError("Falha ao apagar arquivo da base de conhecimento", error),
  );
}

/** Leva documentos, trechos e arquivos: registros numa transação só, objetos depois dela. */
export async function deleteBase(tenantId: string, id: string, actor: KnowledgeActor) {
  const keys = await withTenant(tenantId, async (tx) => {
    const base = await requireBase(tx, id, { lock: true });
    const files = await tx
      .select({ fileId: knowledgeDocument.fileId })
      .from(knowledgeDocument)
      .where(and(eq(knowledgeDocument.baseId, id), isNotNull(knowledgeDocument.fileId)));

    await tx.delete(knowledgeBase).where(eq(knowledgeBase.id, id));
    await auditInTransaction(tx, "knowledge.base_deleted", {
      actor: { id: actor.userId },
      tenantId,
      target: { type: "knowledge_base", id },
      metadata: { documents: base.documents, chunks: base.chunks },
      ip: actor.ip,
    });

    return deleteFileRows(
      tx,
      tenantId,
      files.map((row) => row.fileId as string),
      actor,
    );
  });

  await removeStoredObjects(keys);
}
