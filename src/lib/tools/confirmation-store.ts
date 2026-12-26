import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { type Tx, withTenant } from "@/db/rls";
import { toolConfirmation } from "@/db/schema";
import type { ClickMatch, ConfirmationEnd, ConfirmationStore } from "@/lib/tools/confirmation";

/**
 * O único escritor de `tool_confirmation`. Guarda só hashes: nem o código, nem os argumentos, nem o
 * resumo. Quem decide o que confirmar é `confirmation.ts`; quem apaga por LGPD é `lgpd/tool-data.ts`.
 */
/** A linha de um clique: todos os campos de quem pediu, mais o id. */
const clicked = (match: ClickMatch) =>
  and(
    eq(toolConfirmation.id, match.id),
    eq(toolConfirmation.tenantId, match.tenantId),
    eq(toolConfirmation.via, match.via),
    eq(toolConfirmation.viaId, match.viaId),
    eq(toolConfirmation.userId, match.userId),
    eq(toolConfirmation.tool, match.tool),
  );

const waiting = () => and(eq(toolConfirmation.status, "pending"), isNull(toolConfirmation.usedAt));

type Row = Pick<typeof toolConfirmation.$inferSelect, "status" | "outcomeCode">;

/**
 * Só leitura. A poda leva a linha um dia depois de vencer: `pruned` diz o que a falta dela quer dizer. Pedido
 * em que ninguém clicou venceu; o que um clique tinha tomado, não se sabe.
 */
export async function confirmationEndIn(
  tx: Tx,
  match: ClickMatch,
  pruned: "expired" | "unknown" = "expired",
): Promise<ConfirmationEnd | "pending"> {
  const [row] = await tx
    .select({
      status: toolConfirmation.status,
      outcomeCode: toolConfirmation.outcomeCode,
      live: sql<boolean>`${toolConfirmation.expiresAt} > now()`,
    })
    .from(toolConfirmation)
    .where(clicked(match));
  if (!row) return { status: pruned, outcomeCode: null };
  if (row.status === "pending") return row.live ? "pending" : { status: "expired", outcomeCode: null };
  return endOf(row as Row & { status: Exclude<Row["status"], "pending"> });
}

const endOf = ({
  status,
  outcomeCode,
}: {
  status: Exclude<Row["status"], "pending">;
  outcomeCode: string | null;
}): ConfirmationEnd => ({ status: status === "executing" ? "unknown" : status, outcomeCode });

/** Pela `tx` de quem chama: a conversa e o pedido mudam juntos, ou nenhum muda. */
export async function closeConfirmationIn(tx: Tx, match: ClickMatch): Promise<ConfirmationEnd> {
  const [closed] = await tx
    .update(toolConfirmation)
    .set({
      status: sql`case when ${toolConfirmation.expiresAt} > now() then 'refused' else 'expired' end`,
      usedAt: sql`now()`,
    })
    .where(and(clicked(match), waiting()))
    .returning({ status: toolConfirmation.status });
  if (closed) return { status: closed.status as "refused" | "expired", outcomeCode: null };

  const end = await confirmationEndIn(tx, match);
  if (end === "pending") throw new Error("confirmação pendente depois de encerrada");
  return end;
}

export const confirmationStore: ConfirmationStore = {
  claim: (match) =>
    withTenant(match.tenantId, async (tx) => {
      const [row] = await tx
        .update(toolConfirmation)
        .set({ status: "executing", usedAt: sql`now()` })
        .where(and(clicked(match), waiting(), gt(toolConfirmation.expiresAt, sql`now()`)))
        .returning({ argumentsHash: toolConfirmation.argumentsHash });
      return row ?? null;
    }),

  close: (match) => withTenant(match.tenantId, (tx) => closeConfirmationIn(tx, match)),

  open: ({ tenantId, ...pending }, ttlMinutes) =>
    withTenant(tenantId, async (tx) => {
      const [row] = await tx
        .insert(toolConfirmation)
        .values({
          ...pending,
          tenantId,
          expiresAt: sql`now() + make_interval(mins => ${ttlMinutes})`,
        })
        .returning({ id: toolConfirmation.id, expiresAt: toolConfirmation.expiresAt });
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
