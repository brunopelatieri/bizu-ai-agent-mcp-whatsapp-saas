import { ATTACHMENT_NOT_FOUND, findAttachments } from "@/lib/ai-chat/attachment-store";
import {
  attachmentPages,
  attachmentType,
  attachmentUnreadable,
  attachmentUnsupported,
} from "@/lib/ai-chat/errors";
import { attachmentTokens, omittedAttachment } from "@/lib/ai-chat/history";
import { ATTACHMENT_PDF_PAGES_MAX } from "@/lib/ai-chat/limits";
import { countPdfPages } from "@/lib/ai-chat/pdf";
import { attachmentOwners, isTeam, type TeamOwner, type ThreadOwner } from "@/lib/ai-chat/thread-store";
import type { AiCapability } from "@/lib/ai/constants";
import type { HistoryMessage } from "@/lib/ai/ui-stream";
import { getEnv } from "@/lib/env";
import { AI_ATTACHMENT_OWNER, type FileRecord, openFile, uploadFile } from "@/lib/files";
import { matchesSignature } from "@/lib/files/types";
import {
  type AiAttachment,
  type AiFilePart,
  attachmentCapability,
  isAttachmentType,
  isFilePart,
} from "@/lib/schemas/ai-chat";
import { notFound, TenantRuleError } from "@/lib/tenant/errors";

/**
 * Anexos da conversa (AC9): o envio, o que a mensagem referencia e o que vai ao modelo. Os bytes saem
 * do `StorageProvider` e vão dentro do pedido; o provedor nunca recebe um endereço do Bizu.
 *
 * Só na equipe: o arquivo é guardado na organização e conta no armazenamento dela. O `/admin` não anexa.
 */

async function readBytes({ tenantId }: TeamOwner, fileId: string) {
  const { stream } = await openFile(tenantId, fileId);
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(chunk as Buffer);

  return Buffer.concat(chunks);
}

/** Recebe o arquivo de uma conversa que é da pessoa, ou que ainda não nasceu. */
export async function storeAttachment(
  owner: TeamOwner,
  threadId: string,
  upload: File,
  ip: string | null,
): Promise<AiAttachment> {
  await attachmentOwners(owner, threadId);

  if (upload.size > getEnv().MAX_UPLOAD_MB * 1024 * 1024) {
    throw new TenantRuleError(413, "FILE_TOO_LARGE", "Arquivo grande demais.");
  }
  if (upload.size === 0) throw new TenantRuleError(400, "EMPTY_FILE", "O arquivo está vazio.");

  const mime = upload.type;
  const content = Buffer.from(await upload.arrayBuffer());
  // Antes de abrir o PDF: só o que é o que diz ser.
  if (!isAttachmentType(mime) || !matchesSignature(mime, content)) throw attachmentType();

  let pages: number | undefined;
  if (mime === "application/pdf") {
    pages = (await countPdfPages(content, owner.userId)) ?? undefined;
    if (pages === undefined) throw attachmentUnreadable();
    if (pages > ATTACHMENT_PDF_PAGES_MAX) throw attachmentPages();
  }

  const created = await uploadFile({
    tenantId: owner.tenantId,
    userId: owner.userId,
    name: upload.name,
    mime,
    content,
    ownerType: AI_ATTACHMENT_OWNER,
    ownerId: threadId,
    ip,
  });

  return {
    fileId: created.id,
    name: created.name,
    mime: created.mime,
    size: created.size,
    ...(pages !== undefined && { pages }),
  };
}

/** O arquivo que a pessoa enviou nesta conversa, ou 404. */
export async function ownAttachment(
  owner: TeamOwner,
  threadId: string,
  fileId: string,
): Promise<FileRecord> {
  const owners = await attachmentOwners(owner, threadId);
  const [record] = await findAttachments(owner, [fileId], owners);
  if (!record) throw notFound(ATTACHMENT_NOT_FOUND);

  return record;
}

/**
 * Os anexos que a pergunta nova pede, conferidos **antes** de qualquer gravação: de quem são, se o
 * modelo os recebe e o teto de páginas. A contagem de páginas é refeita aqui, nunca vem do navegador.
 */
export async function resolveAttachments(
  owner: ThreadOwner,
  threadId: string,
  ids: string[],
  capabilities: readonly string[],
): Promise<AiFilePart[]> {
  if (ids.length === 0) return [];
  if (!isTeam(owner)) throw attachmentUnsupported();
  const records = await findAttachments(owner, ids, await attachmentOwners(owner, threadId));
  if (records.length !== ids.length) throw notFound(ATTACHMENT_NOT_FOUND);
  if (records.some(({ mime }) => !capabilities.includes(attachmentCapability(mime)))) {
    throw attachmentUnsupported();
  }

  const parts: AiFilePart[] = [];
  let total = 0;
  for (const { id, name, mime } of records) {
    const part: AiFilePart = { type: "file", fileId: id, filename: name, mediaType: mime };
    if (mime === "application/pdf") {
      const pages = await countPdfPages(await readBytes(owner, id), owner.userId);
      if (pages === null) throw attachmentUnreadable();
      total += pages;
      if (total > ATTACHMENT_PDF_PAGES_MAX) throw attachmentPages();
      part.pages = pages;
    }
    parts.push(part);
  }

  return parts;
}

export type LoadedHistory = {
  messages: HistoryMessage[];
  /** O que os arquivos custam de entrada, e o que o modelo precisa saber receber. */
  attachments?: { tokens: number; requires: AiCapability[] };
};

/**
 * Troca cada referência que `buildHistory` deixou pelo arquivo. O que não existe mais (apagado, ou o
 * objeto perdido) vira o mesmo marcador dos turnos antigos.
 */
export async function loadAttachments(
  owner: ThreadOwner,
  threadId: string,
  history: HistoryMessage[],
): Promise<LoadedHistory> {
  const refs = history.flatMap(({ parts }) => parts.filter(isFilePart));
  if (refs.length === 0) return { messages: history };

  const ids = [...new Set(refs.map(({ fileId }) => fileId))];
  const urls = new Map<string, string>();
  if (isTeam(owner)) {
    const found = await findAttachments(owner, ids, await attachmentOwners(owner, threadId));
    for (const { id, mime } of found) {
      const bytes = await readBytes(owner, id).catch(() => null);
      if (bytes) urls.set(id, `data:${mime};base64,${bytes.toString("base64")}`);
    }
  }

  let tokens = 0;
  const requires = new Set<AiCapability>();
  const messages = history.map(({ role, parts }) => ({
    role,
    parts: parts.map((part) => {
      if (!isFilePart(part)) return part;
      const url = urls.get(part.fileId);
      if (!url) return omittedAttachment(part);
      tokens += attachmentTokens(part);
      requires.add(attachmentCapability(part.mediaType));
      return { type: "file", mediaType: part.mediaType, filename: part.filename, url };
    }),
  }));

  return {
    messages,
    ...(requires.size > 0 && { attachments: { tokens, requires: [...requires] } }),
  };
}
