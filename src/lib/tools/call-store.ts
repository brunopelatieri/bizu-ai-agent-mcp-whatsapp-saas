import { logError } from "@/api/log";
import { type Tx, withPlatformData, withTenant } from "@/db/rls";
import { toolCall } from "@/db/schema";
import type { ToolPrincipal } from "@/lib/auth/principal";
import type { ToolCategory, ToolOutcome } from "@/lib/tools/sets";

/**
 * O único escritor de `tool_call`: uma linha por chamada, **sem argumentos e sem resultado**. É o que a
 * "Atividade" mostra e o que a investigação de um abuso lê.
 */

export type ToolCallRecord = {
  principal: ToolPrincipal;
  tool: string;
  category: ToolCategory;
  outcome: ToolOutcome;
  code: string | null;
  durationMs: number;
};

/** A falha vai para o log: a resposta da ferramenta já existe, e a ação já aconteceu. */
export async function recordToolCall({ principal, ...call }: ToolCallRecord) {
  const { tenantId, userId, portal, via, viaId, run } = principal;
  const insert = async (tx: Tx) => {
    await tx.insert(toolCall).values({
      ...call,
      tenantId,
      via,
      viaId,
      userId: portal ? null : userId,
      portalUserId: portal?.portalUserId ?? null,
      runId: run?.runId ?? null,
    });
  };

  try {
    await (tenantId ? withTenant(tenantId, insert) : withPlatformData(insert));
  } catch (error) {
    logError("Falha ao registrar a chamada de ferramenta", error);
  }
}
