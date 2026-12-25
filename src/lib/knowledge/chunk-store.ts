import { and, asc, count, eq, ilike, isNull, or } from "drizzle-orm";
import { type Tx, withTenant } from "@/db/rls";
import { knowledgeChunk, knowledgeDocument } from "@/db/schema";
import { requireBase } from "@/lib/knowledge/base-store";
import type { Chunk } from "@/lib/knowledge/chunk";

/** Leitor e escritor dos trechos. A busca por vetor chega na KB2, aqui. */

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
        modelRef,
        meta: chunk.meta,
      })),
    );
  }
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
  /** `null`: o achado é no título ou no texto de um documento ainda sem trechos. */
  seq: number | null;
  content: string;
};

/**
 * Procura **exata** (sem diferença de maiúsculas) do dado de um titular: não usa vetor nem provedor.
 * Alcança os trechos, o título e o texto digitado que ainda não virou trecho.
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
            and(isNull(knowledgeDocument.processedAt), ilike(knowledgeDocument.sourceText, pattern)),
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
