import { eq, lt, sql } from "drizzle-orm";
import { type Tx, withPlatformScope } from "@/db/rls";
import { toolCall } from "@/db/schema";
import { getEnv } from "@/lib/env";

/** `tool_call` na exclusão e na poda. A linha não guarda argumento nem resultado: só quem, o quê e quando. */

/** Pessoa anonimizada: a linha dela fica no banco, então o `set null` não dispara. */
export async function forgetToolCallActor(
  tx: Tx,
  person: { userId: string } | { portalUserId: string },
) {
  if ("userId" in person) {
    await tx.update(toolCall).set({ userId: null }).where(eq(toolCall.userId, person.userId));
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
