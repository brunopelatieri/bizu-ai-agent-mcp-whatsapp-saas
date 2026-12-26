import { and, desc, eq, exists, ilike, inArray, isNull, lt, or, type SQL, sql } from "drizzle-orm";
import { type Scope, type Tx, withScope } from "@/db/rls";
import { aiMessage, aiThread } from "@/db/schema";
import { claimAttachments } from "@/lib/ai-chat/attachment-store";
import type { AiMessageRow, AiThreadRow } from "@/db/schema/ai";
import {
  decidedPart,
  decisionOf,
  partWith,
  replacePart,
  requestOf,
  type ToolPart,
  toolNameOf,
} from "@/lib/ai-chat/decision-parts";
import { REQUEST_NOT_FOUND, THREAD_NOT_FOUND, threadBusy, threadFull } from "@/lib/ai-chat/errors";
import {
  HISTORY_MAX_MESSAGES,
  MESSAGES_PAGE,
  THREAD_MAX_MESSAGES,
  THREADS_PAGE,
  TURN_STALE_GRACE_S,
} from "@/lib/ai-chat/limits";
import type { AiMessageStatus } from "@/lib/ai/constants";
import { textOf } from "@/lib/ai/ui-stream";
import { escapeLike } from "@/lib/admin/tenants";
import { getEnv } from "@/lib/env";
import { removeStoredObjects } from "@/lib/files";
import { afterCursor, cursorTime, decodeCursor, encodeCursor } from "@/lib/inbox/cursor";
import { deleteAiFiles, filesOfThreads } from "@/lib/lgpd/ai-data";
import type {
  AiFilePart,
  AiThreadItem,
  AiThreadsQuery,
  UpdateAiThread,
} from "@/lib/schemas/ai-chat";
import { notFound } from "@/lib/tenant/errors";
import { TOOLS } from "@/lib/tools/catalog";
import type { ClickMatch } from "@/lib/tools/confirmation";
import { closeConfirmationIn, confirmationEndIn } from "@/lib/tools/confirmation-store";
import { outcomeOfEnd } from "@/lib/tools/registry";

/**
 * Leitura e escrita de `ai_thread` e `ai_message`. Com `turn-lock.ts` (o turno) e
 * `src/lib/lgpd/ai-data.ts` (exportar e apagar), é quem toca as duas tabelas.
 *
 * A conversa é **da pessoa** (C18): o RLS separa as organizações, e o dono vai em todo `where`. Conversa
 * de outra pessoa responde como inexistente, para quem quer que seja.
 */

/** A pessoa na equipe de uma organização. */
export type TeamOwner = { tenantId: string; userId: string };

/** `tenantId` nulo: a mesma pessoa no assistente da administração (`/admin`). Uma nunca lê a outra. */
export type StaffOwner = { tenantId: string | null; userId: string };

/**
 * O cliente no portal de uma organização: a conta **e** a ficha. Com a ficha refeita, ou religada a outra
 * conta, a conversa antiga não abre para ninguém.
 */
export type PortalOwner = { tenantId: string; portalUserId: string; customerId: string };

export type ThreadOwner = StaffOwner | PortalOwner;

export const isPortal = (owner: ThreadOwner): owner is PortalOwner => "portalUserId" in owner;

export const isTeam = (owner: ThreadOwner): owner is TeamOwner =>
  !isPortal(owner) && owner.tenantId !== null;

/** O `scope` da conversa e do aceite. */
export const kindOf = (owner: ThreadOwner) =>
  isPortal(owner) ? "portal" : owner.tenantId === null ? "platform" : "tenant";

/** As colunas de dono, em `ai_thread` e em `ai_notice_acceptance`. */
export const personOf = (owner: ThreadOwner) =>
  isPortal(owner) ? { portalUserId: owner.portalUserId } : { userId: owner.userId };

/** O escopo do banco. O portal é da organização: quem o separa da equipe é `ownedBy`. */
const scopeOf = ({ tenantId }: ThreadOwner): Scope =>
  tenantId === null ? { kind: "platform" } : { kind: "tenant", tenantId };

/** As linhas do escopo do dono. O banco também separa os dois: o da plataforma não enxerga organização. */
export const withOwner = <T>(owner: ThreadOwner, fn: (tx: Tx) => Promise<T>) =>
  withScope(scopeOf(owner), fn);

export function ownedBy(owner: ThreadOwner, threadId?: string): SQL {
  const { tenantId } = owner;
  const person = isPortal(owner)
    ? [eq(aiThread.portalUserId, owner.portalUserId), eq(aiThread.customerId, owner.customerId)]
    : [eq(aiThread.userId, owner.userId)];

  return and(
    eq(aiThread.scope, kindOf(owner)),
    tenantId === null ? isNull(aiThread.tenantId) : eq(aiThread.tenantId, tenantId),
    ...person,
    threadId ? eq(aiThread.id, threadId) : undefined,
  ) as SQL;
}

/** Turno aberto há mais tempo do que um turno pode durar: o processo dele caiu. */
export const staleTurn = () =>
  sql<boolean>`${aiThread.activeTurnAt} < now() - make_interval(secs => ${getEnv().AI_TURN_TIMEOUT_S + TURN_STALE_GRACE_S})`;

const liveTurn = () =>
  sql<boolean>`(${aiThread.activeTurnId} is not null and not (${staleTurn()}))`;

/** Função: `liveTurn` lê o ambiente, que só existe na hora da requisição. */
const itemColumns = () => ({
  id: aiThread.id,
  title: aiThread.title,
  status: aiThread.status,
  modelId: aiThread.modelId,
  messageCount: aiThread.messageCount,
  lastMessageAt: aiThread.lastMessageAt,
  activeTurn: liveTurn(),
});

const toItem = ({
  lastMessageAt,
  ...row
}: Omit<AiThreadItem, "lastMessageAt"> & { lastMessageAt: Date }): AiThreadItem => ({
  ...row,
  lastMessageAt: lastMessageAt.toISOString(),
});

export async function listThreads(owner: ThreadOwner, query: AiThreadsQuery) {
  const filters = [ownedBy(owner), eq(aiThread.status, query.status)];
  if (query.cursor) {
    filters.push(afterCursor(decodeCursor(query.cursor), aiThread.lastMessageAt, aiThread.id));
  }

  return withOwner(owner, async (tx) => {
    if (query.q) {
      const term = `%${escapeLike(query.q)}%`;
      const inText = tx
        .select({ one: sql`1` })
        .from(aiMessage)
        .where(and(eq(aiMessage.threadId, aiThread.id), ilike(aiMessage.text, term)));
      filters.push(or(ilike(aiThread.title, term), exists(inText)) as SQL);
    }

    const rows = await tx
      .select({ ...itemColumns(), cursorAt: cursorTime(aiThread.lastMessageAt) })
      .from(aiThread)
      .where(and(...filters))
      .orderBy(desc(aiThread.lastMessageAt), desc(aiThread.id))
      .limit(THREADS_PAGE + 1);
    const page = rows.slice(0, THREADS_PAGE);
    const last = page.at(-1);

    return {
      threads: page.map(({ cursorAt: _cursorAt, ...row }) => toItem(row)),
      nextCursor:
        rows.length > THREADS_PAGE && last
          ? encodeCursor({ at: last.cursorAt, id: last.id })
          : null,
    };
  });
}

export async function findThread(owner: ThreadOwner, id: string): Promise<AiThreadRow | null> {
  const [row] = await withOwner(owner, (tx) =>
    tx.select().from(aiThread).where(ownedBy(owner, id)),
  );

  return row ?? null;
}

/** A conversa e uma página de mensagens, das mais novas para trás. */
export async function readThread(owner: ThreadOwner, id: string, before?: number) {
  return withOwner(owner, async (tx) => {
    const [thread] = await tx
      .select({ ...itemColumns(), agentId: aiThread.agentId })
      .from(aiThread)
      .where(ownedBy(owner, id));
    if (!thread) throw notFound(THREAD_NOT_FOUND);

    const rows = await tx
      .select()
      .from(aiMessage)
      .where(and(eq(aiMessage.threadId, id), before ? lt(aiMessage.seq, before) : undefined))
      .orderBy(desc(aiMessage.seq))
      .limit(MESSAGES_PAGE + 1);
    const messages = rows.slice(0, MESSAGES_PAGE).reverse();
    const { agentId, ...item } = thread;

    return {
      thread: toItem(item),
      agentId,
      full: thread.messageCount >= THREAD_MAX_MESSAGES,
      messages,
      nextBefore: rows.length > MESSAGES_PAGE ? (messages[0]?.seq ?? null) : null,
    };
  });
}

export async function updateThread(owner: ThreadOwner, id: string, changes: UpdateAiThread) {
  const [row] = await withOwner(owner, (tx) =>
    tx.update(aiThread).set(changes).where(ownedBy(owner, id)).returning(itemColumns()),
  );
  if (!row) throw notFound(THREAD_NOT_FOUND);

  return toItem(row);
}

const threadAndMessages = async (tx: Tx, threadId: string) => [
  threadId,
  ...(
    await tx.select({ id: aiMessage.id }).from(aiMessage).where(eq(aiMessage.threadId, threadId))
  ).map(({ id }) => id),
];

/**
 * Os donos que um anexo desta conversa pode ter: ela mesma (enviado, ainda sem mensagem) e as mensagens
 * dela. Conversa de outra pessoa é 404; a que ainda não nasceu tem só ela mesma.
 */
export async function attachmentOwners(owner: TeamOwner, threadId: string): Promise<string[]> {
  return withOwner(owner, async (tx) => {
    const [found] = await tx
      .select({ scope: aiThread.scope, userId: aiThread.userId })
      .from(aiThread)
      .where(eq(aiThread.id, threadId));
    if (!found) return [threadId];
    if (found.scope !== kindOf(owner) || found.userId !== owner.userId) {
      throw notFound(THREAD_NOT_FOUND);
    }

    return threadAndMessages(tx, threadId);
  });
}

/**
 * Apaga a conversa, por `cascade` as mensagens, e os anexos dela. Devolve o turno que estava em curso,
 * para parar.
 */
export async function deleteThread(owner: ThreadOwner, id: string) {
  const { activeTurnId, storageKeys } = await withOwner(owner, async (tx) => {
    const [held] = await tx
      .select({ activeTurnId: aiThread.activeTurnId })
      .from(aiThread)
      .where(ownedBy(owner, id))
      .for("update");
    if (!held) throw notFound(THREAD_NOT_FOUND);

    // Antes da conversa: depois, não se sabe mais quais eram as mensagens dela.
    const keys = await deleteAiFiles(tx, filesOfThreads(tx, ownedBy(owner, id)));
    await tx.delete(aiThread).where(ownedBy(owner, id));

    return { activeTurnId: held.activeTurnId, storageKeys: keys };
  });
  await removeStoredObjects(storageKeys);

  return activeTurnId;
}

/** As últimas mensagens, na ordem da conversa, para `buildHistory`. */
export async function recentMessages(owner: ThreadOwner, id: string): Promise<AiMessageRow[]> {
  const rows = await withOwner(owner, (tx) =>
    tx
      .select()
      .from(aiMessage)
      .where(
        and(
          eq(aiMessage.threadId, id),
          exists(tx.select({ one: sql`1` }).from(aiThread).where(ownedBy(owner, id))),
        ),
      )
      .orderBy(desc(aiMessage.seq))
      // Uma folga: a resposta ainda vazia deste turno também está na lista.
      .limit(HISTORY_MAX_MESSAGES + 1),
  );

  return rows.reverse();
}

/** O turno que escreve. Toda gravação dele exige que a conversa ainda seja dele. */
export type TurnRef = ThreadOwner & { threadId: string; turnId: string };

const heldBy = (turn: TurnRef) => and(ownedBy(turn, turn.threadId), eq(aiThread.activeTurnId, turn.turnId));

/**
 * Grava a pergunta e a resposta vazia. A pergunta é gravada **antes** de falar com o provedor: falhou
 * aqui, o turno não começa.
 */
export async function addQuestion(
  turn: TurnRef,
  text: string,
  model: string,
  files: AiFilePart[] = [],
): Promise<string> {
  return withOwner(turn, async (tx) => {
    const [thread] = await tx
      .update(aiThread)
      .set({ messageCount: sql`${aiThread.messageCount} + 2`, lastMessageAt: sql`now()` })
      .where(heldBy(turn))
      .returning({ id: aiThread.id });
    if (!thread) throw notFound(THREAD_NOT_FOUND);
    if (isTeam(turn)) await dropRequest(tx, turn, turn.threadId);

    const [last] = await tx
      .select({ seq: sql<number>`coalesce(max(${aiMessage.seq}), 0)::int` })
      .from(aiMessage)
      .where(eq(aiMessage.threadId, turn.threadId));
    const seq = last?.seq ?? 0;
    const base = { threadId: turn.threadId, tenantId: turn.tenantId };
    const [question, answer] = await tx
      .insert(aiMessage)
      .values([
        { ...base, seq: seq + 1, role: "user", parts: [...files, { type: "text", text }], text },
        { ...base, seq: seq + 2, role: "assistant", status: "streaming", model },
      ])
      .returning({ id: aiMessage.id });
    if (!question || !answer) throw new Error("ai_message não foi criada");

    if (files.length > 0 && isTeam(turn)) {
      await claimAttachments(tx, turn, {
        ids: files.map(({ fileId }) => fileId),
        owners: await threadAndMessages(tx, turn.threadId),
        threadId: turn.threadId,
        messageId: question.id,
      });
    }

    return answer.id;
  });
}

/** O registro de um pedido desta conversa. Todos os campos entram no `where` de quem o consome. */
export const confirmationOf = (
  { tenantId, userId, threadId, confirmationId }: TeamOwner & { threadId: string; confirmationId: string },
  part: ToolPart,
): ClickMatch => ({
  id: confirmationId,
  tenantId,
  userId,
  via: "assistant",
  viaId: threadId,
  tool: toolNameOf(part),
});

/** Só a última mensagem pode ter pedido pendente: mensagem nova cancela o anterior. */
async function lastAnswer(tx: Tx, threadId: string) {
  const [last] = await tx
    .select({ id: aiMessage.id, role: aiMessage.role, parts: aiMessage.parts })
    .from(aiMessage)
    .where(eq(aiMessage.threadId, threadId))
    .orderBy(desc(aiMessage.seq))
    .limit(1);
  return last?.role === "assistant" ? last : null;
}

const saveParts = (tx: Tx, messageId: string, parts: unknown[]) =>
  tx.update(aiMessage).set({ parts }).where(eq(aiMessage.id, messageId));

/** Encerra o pedido sem executar. O que entra na mensagem é o que o registro diz, nunca uma suposição. */
async function closeRequest(tx: Tx, owner: TeamOwner, threadId: string, part: ToolPart) {
  const confirmationId = requestOf(part)?.id as string;
  const end = await closeConfirmationIn(tx, confirmationOf({ ...owner, threadId, confirmationId }, part));
  return decidedPart(part, { ...end, outcome: outcomeOfEnd(end) }, setOf(part));
}

/**
 * A conversa foi solta por prazo com um pedido na tela: um clique pode ter ficado no meio. O cartão passa a
 * dizer o que o registro diz; sem isto ele venceria na tela como "nada foi alterado". O que ninguém clicou
 * segue pendente.
 */
export async function repairRequest(tx: Tx, owner: TeamOwner, threadId: string) {
  const last = await lastAnswer(tx, threadId);
  const part = last?.parts.find((item) => requestOf(item)) as ToolPart | undefined;
  if (!last || !part) return;

  const confirmationId = requestOf(part)?.id as string;
  const match = confirmationOf({ ...owner, threadId, confirmationId }, part);
  const end = await confirmationEndIn(tx, match, "unknown");
  if (end === "pending") return;
  const next = decidedPart(part, { ...end, outcome: outcomeOfEnd(end) }, setOf(part));
  await saveParts(tx, last.id, replacePart(last.parts, confirmationId, next));
}

const setOf = (part: ToolPart) => TOOLS.find(({ name }) => name === toolNameOf(part))?.set;

/** A pessoa escreveu em vez de clicar: o que esperava por ela é cancelado, na transação da pergunta. */
async function dropRequest(tx: Tx, owner: TeamOwner, threadId: string) {
  const last = await lastAnswer(tx, threadId);
  if (!last) return;
  let { parts } = last;
  for (const part of last.parts) {
    const request = requestOf(part);
    if (!request) continue;
    parts = replacePart(parts, request.id, await closeRequest(tx, owner, threadId, part as ToolPart));
  }
  if (parts !== last.parts) await saveParts(tx, last.id, parts);
}

/** A conversa do dono, travada, e o pedido na última mensagem. Com turno em curso, recusa. */
async function lockRequest(tx: Tx, owner: TeamOwner, threadId: string, confirmationId: string) {
  const [thread] = await tx
    .select({ status: aiThread.status, turnId: aiThread.activeTurnId, stale: staleTurn() })
    .from(aiThread)
    .where(ownedBy(owner, threadId))
    .for("update");
  if (!thread) throw notFound(THREAD_NOT_FOUND);
  if (thread.turnId && !thread.stale) throw threadBusy();

  const message = await lastAnswer(tx, threadId);
  const part = message && partWith(message.parts, confirmationId);
  if (!part) throw notFound(REQUEST_NOT_FOUND);
  return { thread, message, part, decided: decisionOf(part) !== null };
}

/** Toma a conversa para o clique, como um turno. `decided`: já houve decisão, e nada foi tomado. */
export const takeDecision = (turn: TurnRef & TeamOwner, confirmationId: string) =>
  withOwner(turn, async (tx) => {
    const { threadId } = turn;
    const { thread, message, part, decided } = await lockRequest(tx, turn, threadId, confirmationId);
    if (decided) return { decided, messageId: message.id, part };
    if (thread.status === "archived") throw threadFull();

    if (thread.turnId) await interruptAnswers(tx, threadId);
    await tx
      .update(aiThread)
      .set({ ...FREE, activeTurnId: turn.turnId, activeTurnAt: sql`now()` })
      .where(ownedBy(turn, threadId));
    return { decided, messageId: message.id, part };
  });

/**
 * Grava o desfecho, solta a conversa e libera uma continuação. Perdeu a conversa no meio: nada muda aqui, e
 * o registro conta o que houve na próxima vez.
 */
export const finishDecision = (
  turn: TurnRef,
  messageId: string,
  confirmationId: string,
  part: ToolPart,
) =>
  withOwner(turn, async (tx) => {
    const [held] = await tx
      .update(aiThread)
      .set({ ...FREE, pendingContinue: true })
      .where(heldBy(turn))
      .returning({ id: aiThread.id });
    if (!held) return;

    const [message] = await tx
      .select({ parts: aiMessage.parts })
      .from(aiMessage)
      .where(and(eq(aiMessage.id, messageId), eq(aiMessage.threadId, turn.threadId)));
    if (message) await saveParts(tx, messageId, replacePart(message.parts, confirmationId, part));
  });

export const refuseRequest = (owner: TeamOwner, threadId: string, confirmationId: string) =>
  withOwner(owner, async (tx) => {
    const { message, part, decided } = await lockRequest(tx, owner, threadId, confirmationId);
    if (decided) return part;

    const next = await closeRequest(tx, owner, threadId, part);
    await saveParts(tx, message.id, replacePart(message.parts, confirmationId, next));
    return next;
  });

/** Na continuação não nasce mensagem: a resposta segue na última do assistente, com o mesmo id. */
export async function reopenAnswer(turn: TurnRef, model: string) {
  return withOwner(turn, async (tx) => {
    const [held] = await tx.select({ id: aiThread.id }).from(aiThread).where(heldBy(turn));
    const [last] = held
      ? await tx
          .select({ id: aiMessage.id, role: aiMessage.role, parts: aiMessage.parts })
          .from(aiMessage)
          .where(eq(aiMessage.threadId, turn.threadId))
          .orderBy(desc(aiMessage.seq))
          .limit(1)
      : [];
    if (last?.role !== "assistant") return null;

    await tx
      .update(aiMessage)
      .set({ status: "streaming", errorCode: null, model })
      .where(eq(aiMessage.id, last.id));

    return { id: last.id, parts: last.parts };
  });
}

/** Depois de um passo. `false`: a conversa já não é deste turno, e nada foi gravado. */
export async function saveAnswerProgress(turn: TurnRef, messageId: string, parts: unknown[]) {
  const rows = await withOwner(turn, (tx) =>
    tx
      .update(aiMessage)
      .set({ parts, text: textOf(parts) })
      .where(
        and(
          eq(aiMessage.id, messageId),
          eq(aiMessage.threadId, turn.threadId),
          inArray(aiMessage.threadId, tx.select({ id: aiThread.id }).from(aiThread).where(heldBy(turn))),
        ),
      )
      .returning({ id: aiMessage.id }),
  );

  return rows.length === 1;
}

export type FinalAnswer = {
  parts: unknown[];
  status: Exclude<AiMessageStatus, "streaming">;
  errorCode: string | null;
  model: string;
};

/**
 * A gravação final e a liberação, na mesma transação e só se a conversa ainda é deste turno: turno
 * vencido que acorda tarde não solta nem sobrescreve o que veio depois.
 */
export async function finishAnswer(turn: TurnRef, messageId: string, answer: FinalAnswer) {
  await withOwner(turn, async (tx) => {
    const [held] = await tx
      .update(aiThread)
      .set({ ...FREE, lastMessageAt: sql`now()` })
      .where(heldBy(turn))
      .returning({ id: aiThread.id });
    if (!held) return;

    await tx
      .update(aiMessage)
      .set({ ...answer, text: textOf(answer.parts) })
      .where(and(eq(aiMessage.id, messageId), eq(aiMessage.threadId, turn.threadId)));
  });
}

/** Conversa sem turno em curso. */
export const FREE = { activeTurnId: null, activeTurnAt: null, stopRequestedAt: null } as const;

/** A resposta que ficou aberta por um turno que morreu. */
export const interruptAnswers = (tx: Tx, threadId: string) =>
  tx
    .update(aiMessage)
    .set({ status: "error", errorCode: "AI_INTERRUPTED" })
    .where(and(eq(aiMessage.threadId, threadId), eq(aiMessage.status, "streaming")));

/** O turno não chegou a começar: solta a conversa e apaga a que nasceu só para ele. */
export async function abandonTurn(turn: TurnRef) {
  await withOwner(turn, async (tx) => {
    const removed = await tx
      .delete(aiThread)
      .where(and(heldBy(turn), eq(aiThread.messageCount, 0)))
      .returning({ id: aiThread.id });
    if (removed.length === 0) await tx.update(aiThread).set(FREE).where(heldBy(turn));
  });
}
