import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import { type Tx, withPlatformScope } from "@/db/rls";
import {
  aiMessage,
  aiNoticeAcceptance,
  aiProviderKey,
  aiTenantSetting,
  aiThread,
  organization,
} from "@/db/schema";
import { deleteTenantUsage, forgetUsageActor } from "@/lib/ai/usage-store";
import { getEnv } from "@/lib/env";

/**
 * LGPD das conversas com o assistente: exportar, apagar e podar `ai_*` (C32). Fica no núcleo, e não no
 * módulo do chat, porque as tabelas continuam existindo com o módulo desligado ou apagado, e o que está
 * nelas é dado pessoal.
 *
 * Tudo por chamada explícita: a conta e a organização são anonimizadas, não apagadas, e o `cascade`
 * das chaves estrangeiras não dispara.
 */

/** Teto de mensagens no zip, das mais novas para trás: o arquivo inteiro é montado em memória. */
const EXPORT_MESSAGE_LIMIT = 20_000;
const DAY_MS = 86_400_000;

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
    list.push({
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

/**
 * Pela `tx` de quem chama: a conversa sai na mesma transação que a pessoa. As mensagens vão por
 * `cascade` da conversa, e um turno em curso para sozinho ao não achar mais a conversa dele.
 */
export async function eraseAiData(tx: Tx, who: AiErasure) {
  if ("customerId" in who) {
    await tx.delete(aiThread).where(eq(aiThread.customerId, who.customerId));
    await forgetUsageActor(tx, { customerId: who.customerId });
    return;
  }

  if ("portalUserId" in who) {
    await tx.delete(aiThread).where(eq(aiThread.portalUserId, who.portalUserId));
    await tx
      .delete(aiNoticeAcceptance)
      .where(eq(aiNoticeAcceptance.portalUserId, who.portalUserId));
    await forgetUsageActor(tx, { portalUserId: who.portalUserId });
    return;
  }

  if (who.userId === undefined) {
    await tx.delete(aiThread).where(eq(aiThread.tenantId, who.tenantId));
    await tx.delete(aiNoticeAcceptance).where(eq(aiNoticeAcceptance.tenantId, who.tenantId));
    await tx.delete(aiTenantSetting).where(eq(aiTenantSetting.tenantId, who.tenantId));
    await tx.delete(aiProviderKey).where(eq(aiProviderKey.tenantId, who.tenantId));
    await deleteTenantUsage(tx, who.tenantId);
    return;
  }

  if (who.tenantId !== undefined) {
    await tx
      .delete(aiThread)
      .where(and(eq(aiThread.userId, who.userId), eq(aiThread.tenantId, who.tenantId)));
    return;
  }

  await tx.delete(aiThread).where(eq(aiThread.userId, who.userId));
  await tx.delete(aiNoticeAcceptance).where(eq(aiNoticeAcceptance.userId, who.userId));
  await forgetUsageActor(tx, { userId: who.userId });
}

/**
 * Poda por prazo: conversas sem mensagem nova há `AI_THREAD_RETENTION_DAYS` (0 desliga), arquivadas ou
 * não. Devolve quantas saíram.
 */
export async function pruneAiData(now = new Date()): Promise<number> {
  const days = getEnv().AI_THREAD_RETENTION_DAYS;
  if (days <= 0) return 0;

  const limit = new Date(now.getTime() - days * DAY_MS);
  const removed = await withPlatformScope("maintenance: conversas do assistente", (tx) =>
    tx
      .delete(aiThread)
      .where(lt(aiThread.lastMessageAt, sql`${limit.toISOString()}::timestamptz`))
      .returning({ id: aiThread.id }),
  );

  return removed.length;
}
