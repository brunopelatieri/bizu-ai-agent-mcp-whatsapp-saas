import { and, count, eq, isNotNull, ne, sql } from "drizzle-orm";
import { type Tx, withPlatformScope } from "@/db/rls";
import { aiThread, member, user } from "@/db/schema";
import type { AiThreadRow } from "@/db/schema/ai";
import {
  agentLocked,
  continueLimit,
  nothingToContinue,
  THREAD_NOT_FOUND,
  threadBusy,
  threadFull,
  tooManyTurns,
} from "@/lib/ai-chat/errors";
import {
  MAX_CONTINUES,
  MAX_TURNS_PER_PERSON,
  THREAD_MAX_MESSAGES,
} from "@/lib/ai-chat/limits";
import {
  FREE,
  interruptAnswers,
  ownedBy,
  staleTurn,
  isTeam,
  scopeOf,
  type ThreadOwner,
  type TurnRef,
  withOwner,
} from "@/lib/ai-chat/thread-store";
import type { AiUsageKind } from "@/lib/ai/constants";
import { AI_THREAD_TITLE_MAX } from "@/lib/schemas/ai-chat";
import { notFound } from "@/lib/tenant/errors";

/** Turno único por conversa, no máximo dois por pessoa, parada e turno abandonado. */

export type TurnRequest = {
  threadId: string;
  kind: AiUsageKind;
  turnId: string;
  /** Texto da pergunta: vira o título da conversa nova. */
  text: string;
  agentId?: string;
};

const titleOf = (text: string) =>
  [...text.replace(/\s+/g, " ").trim()].slice(0, AI_THREAD_TITLE_MAX).join("").trim();

/**
 * Trava o que dá à pessoa o direito de ter conversas ali: o vínculo com a organização ou, no `/admin`, a
 * conta com o papel de proprietário. Remover a pessoa da equipe, ou excluir a conta, apaga as conversas
 * dela na mesma transação: travar isto antes da conversa, na ordem da remoção, impede que um pedido em
 * voo crie outra logo depois.
 */
async function lockStanding(tx: Tx, owner: ThreadOwner): Promise<boolean> {
  const rows = isTeam(owner)
    ? await tx
        .select({ id: member.id })
        .from(member)
        .where(and(eq(member.userId, owner.userId), eq(member.organizationId, owner.tenantId)))
        .for("share")
    : await tx
        .select({ id: user.id })
        .from(user)
        .where(and(eq(user.id, owner.userId), eq(user.role, "platform_owner")))
        .for("share");

  return rows.length > 0;
}

/**
 * Toma o turno, criando a conversa se for a primeira mensagem. Tudo em uma transação que começa pela
 * trava da **pessoa**: sem ela, pedidos paralelos em conversas diferentes passariam todos pelo limite.
 *
 * O limite é da pessoa em todas as organizações dela, e o RLS de uma não enxerga a outra: daí o escopo
 * de plataforma. Por isso o dono vai em cada `where`.
 */
export async function acquireTurn(owner: ThreadOwner, request: TurnRequest): Promise<AiThreadRow> {
  const { threadId, kind, turnId, agentId } = request;

  return withPlatformScope("turno do assistente", async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`ai_turn:${owner.userId}`}, 0))`,
    );

    if (!(await lockStanding(tx, owner))) throw notFound(THREAD_NOT_FOUND);

    const [found] = await tx
      .select({ thread: aiThread, stale: staleTurn() })
      .from(aiThread)
      .where(ownedBy(owner, threadId))
      .for("update");

    if (found && agentId) throw agentLocked();
    if (!found) {
      if (kind === "continue") throw notFound(THREAD_NOT_FOUND);

      // O id vem do navegador. Se já é de outra conversa, nada diz de quem.
      const created = await tx
        .insert(aiThread)
        .values({
          id: threadId,
          scope: scopeOf(owner).kind,
          tenantId: owner.tenantId,
          userId: owner.userId,
          title: titleOf(request.text),
          agentId,
        })
        .onConflictDoNothing()
        .returning({ id: aiThread.id });
      if (created.length === 0) throw notFound(THREAD_NOT_FOUND);
    }

    const thread = found?.thread;
    if (thread) {
      if (thread.status === "archived" || thread.messageCount >= THREAD_MAX_MESSAGES) {
        throw threadFull();
      }
      if (thread.activeTurnId && !found.stale) throw threadBusy();
      if (kind === "continue") {
        if (!thread.pendingContinue) throw nothingToContinue();
        if (thread.continueCount >= MAX_CONTINUES) throw continueLimit();
      }
      if (thread.activeTurnId) await interruptAnswers(tx, threadId);
    }

    const [running] = await tx
      .select({ total: count() })
      .from(aiThread)
      .where(
        and(
          eq(aiThread.userId, owner.userId),
          ne(aiThread.id, threadId),
          isNotNull(aiThread.activeTurnId),
          sql`not (${staleTurn()})`,
        ),
      );
    if ((running?.total ?? 0) >= MAX_TURNS_PER_PERSON) throw tooManyTurns();

    const [taken] = await tx
      .update(aiThread)
      .set({
        activeTurnId: turnId,
        activeTurnAt: sql`now()`,
        stopRequestedAt: null,
        // Um clique rende uma continuação; mensagem nova descarta a que não foi usada.
        pendingContinue: false,
        continueCount: kind === "continue" ? sql`${aiThread.continueCount} + 1` : 0,
      })
      .where(ownedBy(owner, threadId))
      .returning();
    if (!taken) throw new Error("ai_thread não foi tomada");

    return taken;
  });
}

/** Solta a conversa cujo turno venceu e marca a resposta como interrompida. A vaga do mês não volta. */
export async function releaseStaleTurn(owner: ThreadOwner, threadId: string) {
  await withOwner(owner, async (tx) => {
    const released = await tx
      .update(aiThread)
      .set(FREE)
      .where(and(ownedBy(owner, threadId), isNotNull(aiThread.activeTurnId), staleTurn()))
      .returning({ id: aiThread.id });
    if (released.length > 0) await interruptAnswers(tx, threadId);
  });
}

/** Os turnos deste processo. Os de outro veem o pedido de parada no banco, em até 2 s. */
const running = new Map<string, AbortController>();

export function registerTurn(turnId: string): AbortController {
  const controller = new AbortController();
  running.set(turnId, controller);
  return controller;
}

export const unregisterTurn = (turnId: string) => running.delete(turnId);

/** Aborta o turno se ele roda aqui. Sem motivo no `abort`: ele chegaria ao navegador. */
export const abortTurn = (turnId: string | null) => {
  if (turnId) running.get(turnId)?.abort();
};

/** `false`: não havia turno em curso. */
export async function requestStop(owner: ThreadOwner, threadId: string): Promise<boolean> {
  const row = await withOwner(owner, async (tx) => {
    const [marked] = await tx
      .update(aiThread)
      .set({ stopRequestedAt: sql`now()` })
      .where(and(ownedBy(owner, threadId), isNotNull(aiThread.activeTurnId)))
      .returning({ turnId: aiThread.activeTurnId });
    if (marked) return marked;

    const [thread] = await tx
      .select({ turnId: sql<null>`null` })
      .from(aiThread)
      .where(ownedBy(owner, threadId));
    return thread ?? null;
  });
  if (!row) throw notFound(THREAD_NOT_FOUND);

  abortTurn(row.turnId);
  return row.turnId !== null;
}

/** Alguém pediu para parar, ou a conversa já não é deste turno (apagada, vencida)? */
export async function turnMustStop(turn: TurnRef): Promise<boolean> {
  const [row] = await withOwner(turn, (tx) =>
    tx
      .select({ stop: sql<boolean>`${aiThread.stopRequestedAt} is not null` })
      .from(aiThread)
      .where(and(ownedBy(turn, turn.threadId), eq(aiThread.activeTurnId, turn.turnId))),
  );

  return row?.stop ?? true;
}
