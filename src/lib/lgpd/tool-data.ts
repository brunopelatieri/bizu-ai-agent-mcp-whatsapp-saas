import { eq, lt, sql } from "drizzle-orm";
import { type Tx, withPlatformScope } from "@/db/rls";
import { toolApproval, toolCall, toolConfirmation } from "@/db/schema";
import { getEnv } from "@/lib/env";

/**
 * `tool_call`, `tool_confirmation` e `tool_approval` na exclusão e na poda. Nenhuma guarda argumento nem resultado: só quem,
 * o quê e quando.
 */

/** Pessoa anonimizada: a linha dela fica no banco, então o `set null` não dispara. */
export async function forgetToolCallActor(
  tx: Tx,
  person: { userId: string } | { portalUserId: string },
) {
  if ("userId" in person) {
    await tx.update(toolCall).set({ userId: null }).where(eq(toolCall.userId, person.userId));
    // A confirmação e o pedido de exclusão são da pessoa: sem ela, não servem a ninguém.
    await tx.delete(toolConfirmation).where(eq(toolConfirmation.userId, person.userId));
    await tx.delete(toolApproval).where(eq(toolApproval.userId, person.userId));
    return;
  }
  await tx
    .update(toolCall)
    .set({ portalUserId: null })
    .where(eq(toolCall.portalUserId, person.portalUserId));
}

/** Organização excluída: a linha dela fica anonimizada, então o `cascade` não faria isso. */
export async function purgeTenantToolCalls(tx: Tx, tenantId: string) {
  await tx.delete(toolCall).where(eq(toolCall.tenantId, tenantId));
  await tx.delete(toolConfirmation).where(eq(toolConfirmation.tenantId, tenantId));
  await tx.delete(toolApproval).where(eq(toolApproval.tenantId, tenantId));
}

/** Devolve quantas linhas apagou. */
export async function pruneToolCalls(now: Date) {
  const days = getEnv().TOOL_CALL_RETENTION_DAYS;
  const rows = await withPlatformScope("tool_call.prune", (tx) =>
    tx
      .delete(toolCall)
      .where(
        lt(
          toolCall.createdAt,
          sql`${now.toISOString()}::timestamptz - make_interval(days => ${days})`,
        ),
      )
      .returning({ id: toolCall.id }),
  );
  return rows.length;
}

/** As vencidas há mais de um dia. Devolve quantas apagou. */
export async function pruneToolConfirmations(now: Date) {
  const rows = await withPlatformScope("tool_confirmation.prune", (tx) =>
    tx
      .delete(toolConfirmation)
      .where(
        lt(toolConfirmation.expiresAt, sql`${now.toISOString()}::timestamptz - interval '1 day'`),
      )
      .returning({ id: toolConfirmation.id }),
  );
  return rows.length;
}

/** Os pedidos de exclusão vencidos há mais de um dia. Devolve quantos apagou. */
export async function pruneToolApprovals(now: Date) {
  const rows = await withPlatformScope("tool_approval.prune", (tx) =>
    tx
      .delete(toolApproval)
      .where(lt(toolApproval.expiresAt, sql`${now.toISOString()}::timestamptz - interval '1 day'`))
      .returning({ id: toolApproval.id }),
  );
  return rows.length;
}
