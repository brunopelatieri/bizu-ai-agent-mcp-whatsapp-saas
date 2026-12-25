import { asc, eq } from "drizzle-orm";
import { logError } from "@/api/log";
import { type Tx, withTenant } from "@/db/rls";
import { file, knowledgeBase, knowledgeChunk, knowledgeDocument } from "@/db/schema";
import { sanitizeFileName } from "@/lib/files/types";
import type { ZipEntry } from "@/lib/lgpd/zip";
import { getStorage } from "@/lib/storage";

/**
 * A base de conhecimento na exportação e na exclusão. Fica no **núcleo**: não importa
 * `src/lib/knowledge/`, e continua valendo com o módulo desligado ou removido.
 */

/** O zip é montado em memória: passando disto, o original não entra e o índice diz. */
export const KNOWLEDGE_EXPORT_MAX_BYTES = 200 * 1024 * 1024;

/**
 * Exclusão da organização. A linha dela fica (anonimizada), então o `cascade` não dispara. Os
 * arquivos saem junto com os outros `file` do tenant.
 */
export async function deleteKnowledgeOfTenant(tx: Tx, tenantId: string) {
  await tx.delete(knowledgeChunk).where(eq(knowledgeChunk.tenantId, tenantId));
  await tx.delete(knowledgeDocument).where(eq(knowledgeDocument.tenantId, tenantId));
  await tx.delete(knowledgeBase).where(eq(knowledgeBase.tenantId, tenantId));
}

/** Exclusão de uma pessoa: o conteúdo é da organização; sai a autoria. */
export async function detachUserFromKnowledge(tx: Tx, userId: string) {
  await tx.update(knowledgeBase).set({ createdBy: null }).where(eq(knowledgeBase.createdBy, userId));
  await tx
    .update(knowledgeDocument)
    .set({ createdBy: null })
    .where(eq(knowledgeDocument.createdBy, userId));
  await tx
    .update(knowledgeDocument)
    .set({ piiConfirmedBy: null })
    .where(eq(knowledgeDocument.piiConfirmedBy, userId));
}

/** Bases e documentos da organização, com os originais. Os vetores são derivados e não saem. */
export async function knowledgeForExport(tenant: {
  tenantId: string;
  tenantSlug: string;
}): Promise<ZipEntry[]> {
  const { bases, documents } = await withTenant(tenant.tenantId, async (tx) => ({
    bases: await tx.select().from(knowledgeBase).orderBy(asc(knowledgeBase.name)),
    documents: await tx
      .select({
        document: knowledgeDocument,
        key: file.key,
        fileName: file.name,
        size: file.size,
      })
      .from(knowledgeDocument)
      .leftJoin(file, eq(file.id, knowledgeDocument.fileId))
      .orderBy(asc(knowledgeDocument.createdAt)),
  }));
  if (bases.length === 0) return [];

  const folder = `conhecimento-${tenant.tenantSlug}`;
  const originals: ZipEntry[] = [];
  const exported = new Map<string, string>();
  let bytes = 0;

  for (const { document, key, fileName, size } of documents) {
    if (!key || !fileName || bytes + (size ?? 0) > KNOWLEDGE_EXPORT_MAX_BYTES) continue;
    try {
      const stream = await getStorage().get(key);
      if (!stream) continue;
      const parts: Buffer[] = [];
      for await (const part of stream) parts.push(part as Buffer);
      const name = `${folder}/${document.id}-${sanitizeFileName(fileName)}`;
      originals.push({ name, data: Buffer.concat(parts) });
      exported.set(document.id, name);
      bytes += size ?? 0;
    } catch (error) {
      logError("Falha ao ler um original para a exportação", error);
    }
  }

  const index = bases.map((base) => ({
    nome: base.name,
    descricao: base.description,
    uso: base.audience,
    criadaEm: base.createdAt,
    documentos: documents
      .filter(({ document }) => document.baseId === base.id)
      .map(({ document, fileName }) => ({
        titulo: document.title,
        situacao: document.status,
        criadoEm: document.createdAt,
        ...(document.source === "text"
          ? { texto: document.sourceText }
          : {
              arquivo: exported.get(document.id) ?? null,
              ...(exported.has(document.id) ? {} : { arquivoNaoIncluido: fileName }),
            }),
      })),
  }));

  return [
    { name: `${folder}.json`, data: Buffer.from(JSON.stringify(index, null, 2), "utf8") },
    ...originals,
  ];
}
