import { createHash } from "node:crypto";
import { and, eq, inArray, lt, ne, sql } from "drizzle-orm";
import { logError } from "@/api/log";
import { type Tx, withPlatformScope, withTenant } from "@/db/rls";
import { knowledgeBase, knowledgeDocument } from "@/db/schema";
import type {
  KnowledgeDocumentRow,
  KnowledgeErrorCode,
  KnowledgePiiFlag,
} from "@/db/schema/knowledge";
import { KNOWLEDGE_DIMENSIONS } from "@/lib/ai/constants";
import { AiError, type AiErrorCode } from "@/lib/ai/errors";
import { embedModel } from "@/lib/ai/run";
import { getEnv } from "@/lib/env";
import { openFile } from "@/lib/files";
import { type Chunk, chunkDocument } from "@/lib/knowledge/chunk";
import { replaceChunks } from "@/lib/knowledge/chunk-store";
import { documentFile } from "@/lib/knowledge/document-store";
import { ExtractError, extractDocument } from "@/lib/knowledge/extract";
import { extractLimits, knowledgeLimits } from "@/lib/knowledge/limits";
import { scanPersonalData } from "@/lib/knowledge/pii";
import { enqueueIngest, enqueueReindex } from "@/lib/knowledge/queue";

/**
 * O trabalho de `knowledge.ingest` (`spec-conhecimento.md`, "Fontes e ingestão"). **Não roda dentro
 * de uma transação**: cada leitura e cada gravação abre um `withTenant` curto; a extração e os vetores
 * acontecem fora, sem conexão presa. É idempotente: o pg-boss pode repeti-lo.
 *
 * Nada aqui escreve conteúdo de documento em log, em erro nem na fila.
 */

/** Falhas que passam sozinhas: valem nova tentativa. As demais precisam de alguém. */
export const TRANSIENT: readonly AiErrorCode[] = [
  "AI_PROVIDER_UNAVAILABLE",
  "AI_RATE_LIMITED",
  "AI_TIMEOUT",
  "AI_INTERRUPTED",
  "AI_ERROR",
];

/** Dois jobs inteiros (4 tentativas cada). Acima disto o documento está derrubando quem o prepara. */
export const MAX_INGEST_ATTEMPTS = 8;

/** Só muda quem ainda está sendo preparado: apagado ou já resolvido fica como está. */
const settle = (
  tenantId: string,
  documentId: string,
  values: Partial<typeof knowledgeDocument.$inferInsert>,
) =>
  withTenant(tenantId, (tx) =>
    tx
      .update(knowledgeDocument)
      .set(values)
      .where(and(eq(knowledgeDocument.id, documentId), eq(knowledgeDocument.status, "processing"))),
  );

const fail = (tenantId: string, documentId: string, errorCode: KnowledgeErrorCode) =>
  settle(tenantId, documentId, { status: "failed", errorCode, processedAt: new Date() });

/** Marca `processing` e devolve o documento com a base; `null` se não há o que fazer. */
function claim(tenantId: string, documentId: string) {
  return withTenant(tenantId, async (tx) => {
    const [document] = await tx
      .update(knowledgeDocument)
      // Contado antes do trabalho: processo que cai no meio não chega a `catch` nenhum.
      .set({
        status: "processing",
        errorCode: null,
        attempts: sql`${knowledgeDocument.attempts} + 1`,
        attemptedAt: new Date(),
      })
      .where(
        and(
          eq(knowledgeDocument.id, documentId),
          inArray(knowledgeDocument.status, ["pending", "processing"]),
        ),
      )
      .returning();
    if (!document) return null;
    const [base] = await tx.select().from(knowledgeBase).where(eq(knowledgeBase.id, document.baseId));

    return base ? { document, base } : null;
  });
}

async function readOriginal(tenantId: string, document: KnowledgeDocumentRow) {
  if (document.source === "text") {
    return { mimeType: "text/plain", bytes: Buffer.from(document.sourceText ?? "") };
  }

  const record = document.fileId ? await documentFile(tenantId, document.fileId) : null;
  if (!record) throw new ExtractError("EXTRACT_FAILED");
  const { stream } = await openFile(tenantId, record.id);
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(part as Buffer);

  return { mimeType: record.mime, bytes: Buffer.concat(parts) };
}

/** Por que o documento não entra na base, se não entra. */
async function refusal(
  tx: Tx,
  { id, baseId }: KnowledgeDocumentRow,
  contentHash: string,
  chunksAfter: number,
): Promise<KnowledgeErrorCode | null> {
  const [twin] = await tx
    .select({ id: knowledgeDocument.id })
    .from(knowledgeDocument)
    .where(
      and(
        eq(knowledgeDocument.baseId, baseId),
        eq(knowledgeDocument.contentHash, contentHash),
        eq(knowledgeDocument.status, "ready"),
        ne(knowledgeDocument.id, id),
      ),
    )
    .limit(1);
  if (twin) return "DUPLICATE";

  return chunksAfter > getEnv().KNOWLEDGE_MAX_CHUNKS_PER_BASE ? "BASE_FULL" : null;
}

type ModelVectors = { modelRef: string; vectors: number[][] };

type Prepared = {
  chunks: Chunk[];
  current: ModelVectors;
  /** Os vetores do modelo de destino, quando a base está trocando de modelo. */
  next: ModelVectors | null;
  tokens: number;
  chars: number;
  contentHash: string;
  piiFlags: KnowledgePiiFlag[];
};

/**
 * Que vetor vale para o modelo que a base tem **agora**, com a linha travada: a troca de modelo pode ter
 * virado, começado ou sido cancelada depois que o vetor foi pedido. `null`: nenhum dos que há serve.
 */
function vectorsFor(
  base: { embeddingModelRef: string; embeddingNextModelRef: string | null },
  { current, next }: Prepared,
) {
  if (base.embeddingModelRef === current.modelRef) {
    const match = next && next.modelRef === base.embeddingNextModelRef;
    return { ...current, nextVectors: match ? next.vectors : null };
  }

  return next?.modelRef === base.embeddingModelRef ? { ...next, nextVectors: null } : null;
}

/** `stale`: o modelo da base mudou. `incomplete`: falta o vetor do modelo de destino. */
type Committed = "done" | "stale" | "incomplete";

/** A única transação que grava: trechos, contadores e `ready` juntos, ou nada. */
function commit(tenantId: string, documentId: string, baseId: string, prepared: Prepared) {
  return withTenant(tenantId, async (tx): Promise<Committed> => {
    const [base] = await tx
      .select()
      .from(knowledgeBase)
      .where(eq(knowledgeBase.id, baseId))
      .for("update");
    const [document] = await tx
      .select()
      .from(knowledgeDocument)
      .where(and(eq(knowledgeDocument.id, documentId), eq(knowledgeDocument.status, "processing")))
      .for("update");
    if (!base || !document) return "done";

    const { chunks, chars, contentHash, piiFlags, tokens } = prepared;
    const chosen = vectorsFor(base, prepared);
    if (!chosen) return "stale";
    const total = base.chunks - document.chunks + chunks.length;
    const refused = await refusal(tx, document, contentHash, total);
    if (refused) {
      await tx
        .update(knowledgeDocument)
        .set({ status: "failed", errorCode: refused, processedAt: new Date() })
        .where(eq(knowledgeDocument.id, documentId));
      return "done";
    }

    await replaceChunks(tx, document, chunks, chosen.vectors, chosen.modelRef, chosen.nextVectors);
    await tx
      .update(knowledgeBase)
      .set({ chunks: total, chars: Math.max(0, base.chars - document.chars) + chars })
      .where(eq(knowledgeBase.id, baseId));
    await tx
      .update(knowledgeDocument)
      .set({
        status: "ready",
        errorCode: null,
        contentHash,
        piiFlags,
        piiConfirmedAt: null,
        piiConfirmedBy: null,
        chars,
        chunks: chunks.length,
        tokens,
        processedAt: new Date(),
      })
      .where(eq(knowledgeDocument.id, documentId));

    return base.embeddingNextModelRef && !chosen.nextVectors ? "incomplete" : "done";
  });
}

const baseById = async (tenantId: string, baseId: string) => {
  const [base] = await withTenant(tenantId, (tx) =>
    tx.select().from(knowledgeBase).where(eq(knowledgeBase.id, baseId)),
  );
  return base;
};

export async function ingestDocument(
  { tenantId, documentId }: { tenantId: string; documentId: string },
  { lastAttempt = false } = {},
) {
  if (!getEnv().KNOWLEDGE_ENABLED) return;
  const claimed = await claim(tenantId, documentId);
  if (!claimed) return;
  const { document, base } = claimed;
  if (document.attempts > MAX_INGEST_ATTEMPTS) {
    await fail(tenantId, documentId, "EXTRACT_FAILED");
    return;
  }
  /** Espera por algo que não é o documento (plano, teto do dia): não conta como tentativa. */
  const wait = () => settle(tenantId, documentId, { status: "pending", attempts: 0 });
  let stage: KnowledgeErrorCode = "EXTRACT_FAILED";

  try {
    // Sem a feature no plano, espera: quem paga os vetores é a plataforma.
    if (!(await knowledgeLimits(tenantId))) {
      await wait();
      return;
    }

    const extracted = await extractDocument(await readOriginal(tenantId, document), extractLimits());
    const chunks = chunkDocument(extracted);
    if (chunks.length === 0) throw new ExtractError("NO_TEXT");

    const text = extracted.pages.join("\n\n");
    const contentHash = createHash("sha256").update(text).digest("hex");
    const refused = await withTenant(tenantId, (tx) =>
      refusal(tx, document, contentHash, base.chunks - document.chunks + chunks.length),
    );
    if (refused) {
      await fail(tenantId, documentId, refused);
      return;
    }
    // No JSON o trecho guarda o valor decodificado (`\/`, `\uXXXX`), que o texto bruto não mostra.
    const decoded = extracted.format === "json" ? chunks.map((chunk) => chunk.content) : [];
    const piiFlags = scanPersonalData([document.title, text, ...decoded].join("\n"));

    stage = "EMBEDDING_FAILED";
    const vectorsFrom = async (modelRef: string) => {
      const result = await embedModel({
        purpose: "embedding",
        modelRef,
        values: chunks.map((chunk) => chunk.content),
        kind: "document",
        tenantId,
        userId: document.createdBy,
      });
      if (result.vectors.some((vector) => vector.length !== KNOWLEDGE_DIMENSIONS)) {
        // Modelo de outro tamanho é configuração: não adianta tentar de novo.
        throw new AiError("AI_NO_MODEL");
      }
      return { modelRef, vectors: result.vectors, tokens: result.tokens };
    };

    // A virada da troca de modelo pode cair entre o vetor e a gravação: aí refaz, uma vez.
    let committed: Committed = "stale";
    for (let round = 0; round < 2 && committed === "stale"; round += 1) {
      // Lida agora, e não no começo: a extração pode levar meio minuto.
      const models = await baseById(tenantId, base.id);
      if (!models) return;
      const current = await vectorsFrom(models.embeddingModelRef);
      // Sem o segundo vetor o documento entra assim mesmo, e a troca o completa.
      const next = models.embeddingNextModelRef
        ? await vectorsFrom(models.embeddingNextModelRef).catch((error) => {
            if (error instanceof AiError) return null;
            throw error;
          })
        : null;

      committed = await commit(tenantId, documentId, base.id, {
        chunks,
        current,
        next,
        tokens: current.tokens,
        chars: text.length,
        contentHash,
        piiFlags,
      });
    }
    if (committed === "stale") await wait();
    if (committed === "incomplete") await enqueueReindex(tenantId, base.id);
  } catch (error) {
    if (error instanceof ExtractError) {
      await fail(tenantId, documentId, error.code);
      return;
    }
    if (error instanceof AiError) {
      // O teto do dia não é defeito do documento: ele espera a próxima janela.
      if (error.aiCode === "AI_BUDGET_REACHED") {
        await wait();
        return;
      }
      if (!TRANSIENT.includes(error.aiCode)) {
        // O modelo antigo pode ter sido desligado, e é a troca em curso que resolve: espera por ela.
        if ((await baseById(tenantId, base.id))?.status === "reindexing") {
          await wait();
          return;
        }
        await fail(tenantId, documentId, "EMBEDDING_FAILED");
        return;
      }
    }

    if (lastAttempt) await fail(tenantId, documentId, stage);
    // Erro novo, sem `cause`: o do banco traz o conteúdo nos parâmetros, e o pg-boss guarda o erro.
    const kind = error instanceof AiError ? error.aiCode : error instanceof Error ? error.name : "?";
    const safe = new Error(`knowledge.ingest: ${stage} (${kind})`);
    logError("Falha ao preparar documento da base", safe);
    throw safe;
  }
}

/** Documento parado (fila perdida, teto do dia, processo que caiu) volta à fila. */
export async function sweepPending() {
  if (!getEnv().KNOWLEDGE_ENABLED) return;

  const lastSeen = sql`coalesce(${knowledgeDocument.attemptedAt}, ${knowledgeDocument.createdAt})`;
  const stale = await withPlatformScope("knowledge.sweep", (tx) =>
    tx
      .select({ tenantId: knowledgeDocument.tenantId, id: knowledgeDocument.id })
      .from(knowledgeDocument)
      .where(
        and(
          inArray(knowledgeDocument.status, ["pending", "processing"]),
          lt(lastSeen, sql`now() - interval '10 minutes'`),
        ),
      )
      .orderBy(lastSeen)
      .limit(500),
  );

  // A fila é `exclusive` por documento: o que já tem job vivo não é repetido.
  for (const { tenantId, id } of stale) await enqueueIngest(tenantId, id);
}
