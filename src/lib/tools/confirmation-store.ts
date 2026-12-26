import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { withTenant } from "@/db/rls";
import { toolConfirmation } from "@/db/schema";
import type { ConfirmationStore } from "@/lib/tools/confirmation";

/**
 * O único escritor de `tool_confirmation`. Guarda só hashes: nem o código, nem os argumentos, nem o
 * resumo. Quem decide o que confirmar é `confirmation.ts`; quem apaga por LGPD é `lgpd/tool-data.ts`.
 */
export const confirmationStore: ConfirmationStore = {
  open: ({ tenantId, ...pending }, ttlMinutes) =>
    withTenant(tenantId, async (tx) => {
      const [row] = await tx
        .insert(toolConfirmation)
        .values({
          ...pending,
          tenantId,
          expiresAt: sql`now() + make_interval(mins => ${ttlMinutes})`,
        })
        .returning({ expiresAt: toolConfirmation.expiresAt });
      if (!row) throw new Error("confirmação não gravada");
      return row;
    }),

  /** Uma sentença só: duas chamadas com o mesmo código, uma passa e a outra não acha a linha. */
  consume: (match) =>
    withTenant(match.tenantId, async (tx) => {
      const [row] = await tx
        .update(toolConfirmation)
        .set({ status: "executing", usedAt: sql`now()` })
        .where(
          and(
            eq(toolConfirmation.tokenHash, match.tokenHash),
            eq(toolConfirmation.argumentsHash, match.argumentsHash),
            eq(toolConfirmation.tenantId, match.tenantId),
            eq(toolConfirmation.via, match.via),
            eq(toolConfirmation.viaId, match.viaId),
            eq(toolConfirmation.userId, match.userId),
            eq(toolConfirmation.tool, match.tool),
            eq(toolConfirmation.status, "pending"),
            isNull(toolConfirmation.usedAt),
            gt(toolConfirmation.expiresAt, sql`now()`),
          ),
        )
        .returning({ id: toolConfirmation.id });
      return row?.id ?? null;
    }),

  settle: ({ id, tenantId, status, outcomeCode }) =>
    withTenant(tenantId, async (tx) => {
      await tx
        .update(toolConfirmation)
        .set({ status, outcomeCode })
        .where(
          and(
            eq(toolConfirmation.id, id),
            eq(toolConfirmation.tenantId, tenantId),
            eq(toolConfirmation.status, "executing"),
          ),
        );
    }),
};
