import { and, asc, desc, eq, inArray, lt, notExists, or, type SQL, sql } from "drizzle-orm";
import { type Tx, withPlatformScope } from "@/db/rls";
import {
  aiMessage,
  aiNoticeAcceptance,
  aiProviderKey,
  aiTenantSetting,
  aiThread,
  file,
  organization,
  platformSetting,
} from "@/db/schema";
import { deleteTenantUsage, forgetUsageActor } from "@/lib/ai/usage-store";
import { getEnv } from "@/lib/env";
import { AI_ATTACHMENT_OWNER, removeStoredObjects } from "@/lib/files";
import { isFilePart } from "@/lib/schemas/ai-chat";

/**
 * LGPD das conversas com o assistente: exportar, apagar e podar `ai_*` (C32). Fica no núcleo, e não no
 * módulo do chat, porque as tabelas continuam existindo com o módulo desligado ou apagado, e o que está
 * nelas é dado pessoal.
 *
 * Tudo por chamada explícita: a conta e a organização são anonimizadas, não apagadas, e o `cascade`
 * das chaves estrangeiras não dispara.
 *
 * Os anexos são linhas de `file` com `owner_type = ai_message`, sem chave estrangeira para a conversa:
 * saem daqui junto com ela, e os objetos, depois do commit (`removeStoredObjects`).
 */

/**
 * A linha de `platform_setting` do assistente da administração. O valor guarda quem aceitou o termo
 * (`acceptedBy`), e por isso a chave mora aqui: quem apaga a pessoa roda sem o módulo.
 */
export const AI_CHAT_SETTING_KEY = "ai_chat";

/** Teto de mensagens no zip, das mais novas para trás: o arquivo inteiro é montado em memória. */
const EXPORT_MESSAGE_LIMIT = 20_000;
const DAY_MS = 86_400_000;
/** Anexo enviado e nunca usado em mensagem. */
const PENDING_FILE_HOURS = 24;
/** Quantos anexos sem mensagem saem por rodada; o resto fica para a próxima. */
const PENDING_FILE_BATCH = 5_000;

/**
 * Os anexos das conversas que `threads` escolhe: os das mensagens e os ainda por enviar, cujo dono é a
 * própria conversa. Vale enquanto as conversas existem.
 */
export const filesOfThreads = (tx: Tx, threads: SQL): SQL =>
  or(
    inArray(file.ownerId, tx.select({ id: aiThread.id }).from(aiThread).where(threads)),
    inArray(
      file.ownerId,
      tx
        .select({ id: aiMessage.id })
        .from(aiMessage)
        .innerJoin(aiThread, eq(aiMessage.threadId, aiThread.id))
        .where(threads),
    ),
  ) as SQL;

/** Apaga os registros e devolve as chaves. Só alcança arquivo de conversa. */
export async function deleteAiFiles(tx: Tx, where: SQL): Promise<string[]> {
  const rows = await tx
    .delete(file)
    .where(and(eq(file.ownerType, AI_ATTACHMENT_OWNER), where))
    .returning({ key: file.key });

  return rows.map(({ key }) => key);
}

/** As conversas saem com os anexos delas. Devolve as chaves dos objetos. */
async function deleteThreads(tx: Tx, threads: SQL, alsoFiles?: SQL): Promise<string[]> {
  const conversationFiles = filesOfThreads(tx, threads);
  const keys = await deleteAiFiles(
    tx,
    (alsoFiles ? or(conversationFiles, alsoFiles) : conversationFiles) as SQL,
  );
  await tx.delete(aiThread).where(threads);

  return keys;
}

type Person = { userId: string } | { portalUserId: string };

const threadsOf = (person: Person) =>
  "userId" in person
    ? eq(aiThread.userId, person.userId)
    : eq(aiThread.portalUserId, person.portalUserId);

/** O texto da mensagem e o **nome** das ferramentas usadas; o que elas devolveram não sai. */
const toolNames = (parts: unknown[]) => [
  ...new Set(
    parts.flatMap((part) => {
      const type = (part as { type?: unknown } | null)?.type;
      return typeof type === "string" && type.startsWith("tool-") ? [type.slice(5)] : [];
    }),
  ),
];

/** `conversas-com-o-assistente.json`. Pela `tx` de plataforma da exportação: atravessa organizações. */
export async function exportAiData(tx: Tx, person: Person, limit = EXPORT_MESSAGE_LIMIT) {
  const threads = await tx
    .select({
      id: aiThread.id,
      organizacao: organization.name,
      titulo: aiThread.title,
      situacao: aiThread.status,
      criadaEm: aiThread.createdAt,
      ultimaMensagemEm: aiThread.lastMessageAt,
    })
    .from(aiThread)
    .leftJoin(organization, eq(aiThread.tenantId, organization.id))
    .where(threadsOf(person))
    .orderBy(asc(aiThread.createdAt), asc(aiThread.id));

  const sizes = new Map(
    (
      await tx
        .select({ id: file.id, size: file.size })
        .from(file)
        .where(
          and(eq(file.ownerType, AI_ATTACHMENT_OWNER), filesOfThreads(tx, threadsOf(person))),
        )
    ).map(({ id, size }) => [id, size]),
  );
  /** Nome, tipo e tamanho; o conteúdo não vai no pacote, como a mídia das conversas de WhatsApp. */
  const attachmentsOf = (parts: unknown[]) =>
    parts.filter(isFilePart).map(({ fileId, filename, mediaType }) => ({
      nome: filename,
      tipo: mediaType,
      tamanho: sizes.get(fileId) ?? null,
    }));

  const rows = await tx
    .select({
      threadId: aiMessage.threadId,
      role: aiMessage.role,
      parts: aiMessage.parts,
      text: aiMessage.text,
      createdAt: aiMessage.createdAt,
    })
    .from(aiMessage)
    .innerJoin(aiThread, eq(aiMessage.threadId, aiThread.id))
    .where(threadsOf(person))
    .orderBy(desc(aiMessage.createdAt), desc(aiMessage.seq))
    .limit(limit + 1);

  const byThread = new Map<string, unknown[]>();
  for (const row of rows.slice(0, limit).reverse()) {
    const list = byThread.get(row.threadId) ?? [];
    const attachments = attachmentsOf(row.parts);
    list.push({
      ...(attachments.length > 0 && { anexos: attachments }),
      em: row.createdAt.toISOString(),
      autor: row.role === "user" ? "pessoa" : "assistente",
      texto: row.text,
      ferramentas: toolNames(row.parts),
    });
    byThread.set(row.threadId, list);
  }

  return {
    conversations: threads.map(({ id, ...thread }) => ({
      ...thread,
      mensagens: byThread.get(id) ?? [],
    })),
    truncated: rows.length > limit,
  };
}

/** Quem está sendo apagado. Cada forma apaga só o que é daquele dono. */
export type AiErasure =
  /** A conta da equipe, em todas as organizações e no `/admin`. */
  | { userId: string; tenantId?: undefined }
  /** Só naquela organização: a pessoa saiu da equipe. Aceite e uso ficam, como contagem e prova. */
  | { userId: string; tenantId: string }
  /** A conta do portal, em todas as organizações. */
  | { portalUserId: string }
  /** Um cadastro de cliente: só as conversas dele naquela organização. */
  | { customerId: string }
  | { tenantId: string; userId?: undefined };

/** Quem ligou o assistente do `/admin` e aceitou o termo dele. A data e a versão ficam. */
async function forgetPlatformAcceptance(tx: Tx, userId: string) {
  const ours = eq(platformSetting.key, AI_CHAT_SETTING_KEY);
  await tx
    .update(platformSetting)
    .set({ value: sql`jsonb_set(${platformSetting.value}, '{acceptedBy}', 'null'::jsonb)` })
    .where(and(ours, sql`${platformSetting.value} ->> 'acceptedBy' = ${userId}`));
  await tx
    .update(platformSetting)
    .set({ updatedBy: null })
    .where(and(ours, eq(platformSetting.updatedBy, userId)));
}

/**
 * Pela `tx` de quem chama: a conversa sai na mesma transação que a pessoa. As mensagens vão por
 * `cascade` da conversa, e um turno em curso para sozinho ao não achar mais a conversa dele. Devolve as
 * chaves dos anexos, para quem chama apagar os objetos **depois do commit**.
 */
export async function eraseAiData(tx: Tx, who: AiErasure): Promise<string[]> {
  if ("customerId" in who) {
    const keys = await deleteThreads(tx, eq(aiThread.customerId, who.customerId));
    await forgetUsageActor(tx, { customerId: who.customerId });
    return keys;
  }

  if ("portalUserId" in who) {
    const keys = await deleteThreads(tx, eq(aiThread.portalUserId, who.portalUserId));
    await tx
      .delete(aiNoticeAcceptance)
      .where(eq(aiNoticeAcceptance.portalUserId, who.portalUserId));
    await forgetUsageActor(tx, { portalUserId: who.portalUserId });
    return keys;
  }

  if (who.userId === undefined) {
    const keys = await deleteAiFiles(tx, eq(file.tenantId, who.tenantId));
    await tx.delete(aiThread).where(eq(aiThread.tenantId, who.tenantId));
    await tx.delete(aiNoticeAcceptance).where(eq(aiNoticeAcceptance.tenantId, who.tenantId));
    await tx.delete(aiTenantSetting).where(eq(aiTenantSetting.tenantId, who.tenantId));
    await tx.delete(aiProviderKey).where(eq(aiProviderKey.tenantId, who.tenantId));
    await deleteTenantUsage(tx, who.tenantId);
    return keys;
  }

  // `createdBy`: o envio para uma conversa que nunca chegou a nascer não pende de conversa nenhuma.
  if (who.tenantId !== undefined) {
    return deleteThreads(
      tx,
      and(eq(aiThread.userId, who.userId), eq(aiThread.tenantId, who.tenantId)) as SQL,
      and(eq(file.createdBy, who.userId), eq(file.tenantId, who.tenantId)),
    );
  }

  const keys = await deleteThreads(
    tx,
    eq(aiThread.userId, who.userId),
    eq(file.createdBy, who.userId),
  );
  await tx.delete(aiNoticeAcceptance).where(eq(aiNoticeAcceptance.userId, who.userId));
  await forgetUsageActor(tx, { userId: who.userId });
  await forgetPlatformAcceptance(tx, who.userId);
  return keys;
}

/**
 * O anexo que ficou sem mensagem. Trava primeiro e apaga em outro comando, que repete a condição: o envio
 * que confirmou entre os dois já aparece, e o anexo que ele acabou de usar fica.
 */
async function pruneUnusedFiles(tx: Tx, now: Date): Promise<string[]> {
  const limit = new Date(now.getTime() - PENDING_FILE_HOURS * 3_600_000);
  const unused = and(
    eq(file.ownerType, AI_ATTACHMENT_OWNER),
    lt(file.createdAt, sql`${limit.toISOString()}::timestamptz`),
    notExists(tx.select({ one: sql`1` }).from(aiMessage).where(eq(aiMessage.id, file.ownerId))),
  ) as SQL;
  const locked = await tx
    .select({ id: file.id })
    .from(file)
    .where(unused)
    .limit(PENDING_FILE_BATCH)
    .for("update", { skipLocked: true });
  if (locked.length === 0) return [];

  const ids = locked.map(({ id }) => id);
  return deleteAiFiles(tx, and(inArray(file.id, ids), unused) as SQL);
}

/**
 * Poda por prazo: conversas sem mensagem nova há `AI_THREAD_RETENTION_DAYS` (0 desliga), arquivadas ou
 * não, com os anexos; e, sempre, o anexo enviado e nunca usado há mais de 24 h. Devolve quantas
 * conversas saíram.
 */
export async function pruneAiData(now = new Date()): Promise<number> {
  const days = getEnv().AI_THREAD_RETENTION_DAYS;
  const { threads, keys } = await withPlatformScope(
    "maintenance: conversas do assistente",
    async (tx) => {
      const keys = await pruneUnusedFiles(tx, now);
      if (days <= 0) return { threads: 0, keys };

      const limit = new Date(now.getTime() - days * DAY_MS);
      // Travadas antes dos arquivos: a que receber mensagem neste instante não é podada pela metade.
      // A condição, e não a lista de ids, vai nos comandos seguintes: uma lista longa estoura o limite
      // de parâmetros do Postgres.
      const stale = lt(aiThread.lastMessageAt, sql`${limit.toISOString()}::timestamptz`);
      const locked = await tx.select({ id: aiThread.id }).from(aiThread).where(stale).for("update");
      if (locked.length === 0) return { threads: 0, keys };

      keys.push(...(await deleteThreads(tx, stale)));
      return { threads: locked.length, keys };
    },
  );
  await removeStoredObjects(keys);

  return threads;
}
