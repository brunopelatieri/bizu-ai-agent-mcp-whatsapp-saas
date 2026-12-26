import {
  and,
  asc,
  cosineDistance,
  count,
  eq,
  ilike,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";
import { type Tx, withTenant } from "@/db/rls";
import { knowledgeBase, knowledgeChunk, knowledgeDocument } from "@/db/schema";
import type { KnowledgeAudience, KnowledgeChunkMeta } from "@/db/schema/knowledge";
import { requireBase } from "@/lib/knowledge/base-store";
import type { Chunk } from "@/lib/knowledge/chunk";

/** Leitor e escritor dos trechos. A única consulta por vetor do projeto mora aqui. */

/** Linhas por `insert`: o protocolo do Postgres tem teto de parâmetros. */
const INSERT_BATCH = 500;

export const CHUNKS_PAGE = 20;
const FIND_LIMIT = 50;

export async function replaceChunks(
  tx: Tx,
  document: { id: string; tenantId: string; baseId: string },
  chunks: Chunk[],
  vectors: number[][],
  modelRef: string,
  /** Só na troca de modelo (KB3): os vetores do modelo de destino. */
  nextVectors: number[][] | null = null,
) {
  await tx.delete(knowledgeChunk).where(eq(knowledgeChunk.documentId, document.id));

  for (let start = 0; start < chunks.length; start += INSERT_BATCH) {
    await tx.insert(knowledgeChunk).values(
      chunks.slice(start, start + INSERT_BATCH).map((chunk, index) => ({
        tenantId: document.tenantId,
        baseId: document.baseId,
        documentId: document.id,
        seq: start + index,
        content: chunk.content,
        embedding: vectors[start + index] as number[],
        embeddingNext: nextVectors?.[start + index] ?? null,
        modelRef,
        meta: chunk.meta,
      })),
    );
  }
}

// --- Troca do modelo de vetores (KB3). Quem chama trava a base antes de escrever. ------------

const inBase = (baseId: string) => eq(knowledgeChunk.baseId, baseId);
const withoutNext = (baseId: string) => and(inBase(baseId), isNull(knowledgeChunk.embeddingNext));

/** Trechos da base, quantos já têm o vetor novo e o tamanho do texto, para a estimativa. */
export async function reindexCounts(tx: Tx, baseId: string) {
  const [row] = await tx
    .select({
      total: count(),
      done: count(knowledgeChunk.embeddingNext),
      bytes: sql<number>`coalesce(sum(octet_length(${knowledgeChunk.content})), 0)`.mapWith(Number),
    })
    .from(knowledgeChunk)
    .where(inBase(baseId));

  return { total: row?.total ?? 0, done: row?.done ?? 0, bytes: row?.bytes ?? 0 };
}

export function chunksWithoutNext(tx: Tx, baseId: string, limit: number) {
  return tx
    .select({ id: knowledgeChunk.id, content: knowledgeChunk.content })
    .from(knowledgeChunk)
    .where(withoutNext(baseId))
    .orderBy(asc(knowledgeChunk.id))
    .limit(limit);
}

export async function countWithoutNext(tx: Tx, baseId: string) {
  const [row] = await tx.select({ total: count() }).from(knowledgeChunk).where(withoutNext(baseId));

  return row?.total ?? 0;
}

/** Trecho apagado no meio não está mais lá: o `update` não grava nada, e nada sobra. */
export async function setNextVectors(tx: Tx, rows: Array<{ id: string; vector: number[] }>) {
  for (const { id, vector } of rows) {
    await tx
      .update(knowledgeChunk)
      .set({ embeddingNext: vector })
      .where(eq(knowledgeChunk.id, id));
  }
}

/** A virada: o vetor novo passa a ser o da busca, numa instrução só. */
export async function promoteNextVectors(tx: Tx, baseId: string, modelRef: string) {
  await tx
    .update(knowledgeChunk)
    .set({ embedding: sql`${knowledgeChunk.embeddingNext}`, modelRef, embeddingNext: null })
    .where(inBase(baseId));
}

export async function clearNextVectors(tx: Tx, baseId: string) {
  await tx
    .update(knowledgeChunk)
    .set({ embeddingNext: null })
    .where(and(inBase(baseId), isNotNull(knowledgeChunk.embeddingNext)));
}

export type NearestChunk = {
  baseId: string;
  documentId: string;
  content: string;
  meta: KnowledgeChunkMeta;
  distance: number;
};

/**
 * Os trechos mais próximos de um vetor, por busca **exata** (sem índice aproximado: com RLS ele
 * devolveria menos do que devia). O filtro por base vem antes da comparação, o do modelo impede
 * comparar vetores de modelos diferentes, e só documento pronto entra. Em busca externa, só base
 * que responde a clientes, conferida nesta mesma instrução (entre a escolha das bases e a consulta há
 * a chamada ao provedor), e documento com sinal de dado pessoal só depois de confirmado.
 */
export function nearestChunks(
  tx: Tx,
  {
    baseIds,
    modelRef,
    vector,
    audience,
    limit,
  }: {
    baseIds: string[];
    modelRef: string;
    vector: number[];
    audience: KnowledgeAudience;
    limit: number;
  },
): Promise<NearestChunk[]> {
  const distance = cosineDistance(knowledgeChunk.embedding, vector);
  const visible = tx
    .select({ id: knowledgeDocument.id })
    .from(knowledgeDocument)
    .where(
      and(
        inArray(knowledgeDocument.baseId, baseIds),
        eq(knowledgeDocument.status, "ready"),
        audience === "internal"
          ? undefined
          : and(
              or(
                sql`cardinality(${knowledgeDocument.piiFlags}) = 0`,
                isNotNull(knowledgeDocument.piiConfirmedAt),
              ),
              inArray(
                knowledgeDocument.baseId,
                tx
                  .select({ id: knowledgeBase.id })
                  .from(knowledgeBase)
                  .where(eq(knowledgeBase.audience, "external")),
              ),
            ),
      ),
    );

  return tx
    .select({
      baseId: knowledgeChunk.baseId,
      documentId: knowledgeChunk.documentId,
      content: knowledgeChunk.content,
      meta: knowledgeChunk.meta,
      distance: sql<number>`${distance}`.mapWith(Number),
    })
    .from(knowledgeChunk)
    .where(
      and(
        inArray(knowledgeChunk.baseId, baseIds),
        eq(knowledgeChunk.modelRef, modelRef),
        inArray(knowledgeChunk.documentId, visible),
      ),
    )
    .orderBy(distance)
    .limit(limit);
}

/** Os trechos de um documento, em ordem, sem os vetores. */
export async function listChunks(tx: Tx, documentId: string, page: number) {
  const where = eq(knowledgeChunk.documentId, documentId);
  const chunks = await tx
    .select({
      id: knowledgeChunk.id,
      seq: knowledgeChunk.seq,
      content: knowledgeChunk.content,
      meta: knowledgeChunk.meta,
    })
    .from(knowledgeChunk)
    .where(where)
    .orderBy(asc(knowledgeChunk.seq))
    .limit(CHUNKS_PAGE)
    .offset((page - 1) * CHUNKS_PAGE);
  const [total] = await tx.select({ total: count() }).from(knowledgeChunk).where(where);

  return { chunks, total: total?.total ?? 0 };
}

export type FindMatch = {
  documentId: string;
  title: string;
  /** `null`: o achado é no título ou no texto de um documento sem trechos (na fila ou com falha). */
  seq: number | null;
  content: string;
};

/**
 * Procura **exata** (sem diferença de maiúsculas) do dado de um titular: não usa vetor nem provedor.
 * Alcança os trechos, o título e o texto digitado que não virou trecho.
 */
export async function findInBase(tenantId: string, baseId: string, query: string) {
  // `%`, `_` e `\` são texto, não curinga.
  const pattern = `%${query.replace(/[\\%_]/g, "\\$&")}%`;

  return withTenant(tenantId, async (tx): Promise<FindMatch[]> => {
    await requireBase(tx, baseId);

    const inChunks = await tx
      .select({
        documentId: knowledgeChunk.documentId,
        title: knowledgeDocument.title,
        seq: knowledgeChunk.seq,
        content: knowledgeChunk.content,
      })
      .from(knowledgeChunk)
      .innerJoin(knowledgeDocument, eq(knowledgeDocument.id, knowledgeChunk.documentId))
      .where(and(eq(knowledgeChunk.baseId, baseId), ilike(knowledgeChunk.content, pattern)))
      .orderBy(asc(knowledgeDocument.title), asc(knowledgeChunk.seq))
      .limit(FIND_LIMIT);

    const elsewhere = await tx
      .select({
        documentId: knowledgeDocument.id,
        title: knowledgeDocument.title,
        content: knowledgeDocument.sourceText,
      })
      .from(knowledgeDocument)
      .where(
        and(
          eq(knowledgeDocument.baseId, baseId),
          or(
            ilike(knowledgeDocument.title, pattern),
            and(eq(knowledgeDocument.chunks, 0), ilike(knowledgeDocument.sourceText, pattern)),
          ),
        ),
      )
      .limit(FIND_LIMIT);

    const found = new Set(inChunks.map((match) => match.documentId));

    return [
      ...inChunks,
      ...elsewhere
        .filter((match) => !found.has(match.documentId))
        .map((match) => ({ ...match, seq: null, content: (match.content ?? "").slice(0, 300) })),
    ];
  });
}
