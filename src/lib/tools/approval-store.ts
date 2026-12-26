import { and, count, desc, eq, gt, sql } from "drizzle-orm";
import { withTenant } from "@/db/rls";
import { toolApproval } from "@/db/schema";
import type { ApprovalOwner, ApprovalStore } from "@/lib/tools/approval";

/**
 * O único escritor de `tool_approval`. Guarda só ids e o hash do que o assistente leu. Quem decide é
 * `approval.ts`; quem apaga por LGPD é `lgpd/tool-data.ts`.
 */

/** Até a recusa ou o vencimento deixar o mesmo alvo ser pedido de novo. */
const REST_MINUTES = 10;

const columns = {
  id: toolApproval.id,
  viaId: toolApproval.viaId,
  tool: toolApproval.tool,
  targetId: toolApproval.targetId,
  stateHash: toolApproval.stateHash,
  status: toolApproval.status,
  outcomeCode: toolApproval.outcomeCode,
  expiresAt: toolApproval.expiresAt,
  createdAt: toolApproval.createdAt,
  /** O relógio é o do banco. */
  overdue: sql<boolean>`${toolApproval.expiresAt} <= now()`,
  resting: sql<boolean>`coalesce(${toolApproval.decidedAt}, ${toolApproval.expiresAt}) > now() - make_interval(mins => ${REST_MINUTES})`,
};

const ownedBy = ({ tenantId, via, viaId, userId }: ApprovalOwner) => [
  eq(toolApproval.tenantId, tenantId),
  eq(toolApproval.via, via),
  eq(toolApproval.viaId, viaId),
  eq(toolApproval.userId, userId),
];

const waiting = () => [eq(toolApproval.status, "pending"), gt(toolApproval.expiresAt, sql`now()`)];

export const approvalStore: ApprovalStore = {
  latest: ({ tool, targetId, ...owner }) =>
    withTenant(owner.tenantId, async (tx) => {
      const [row] = await tx
        .select(columns)
        .from(toolApproval)
        .where(and(...ownedBy(owner), eq(toolApproval.tool, tool), eq(toolApproval.targetId, targetId)))
        .orderBy(desc(toolApproval.createdAt))
        .limit(1);
      return row ?? null;
    }),

  open: (request, { ttlMinutes, maxPending }) =>
    withTenant(request.tenantId, async (tx) => {
      const { tenantId, via, viaId, userId, tool, targetId, stateHash } = request;
      // O teto é por conexão no MCP e por pessoa nas outras origens, como a `budgetKey`.
      const budget = via === "mcp" ? viaId : userId;
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`tool_approval:${tenantId}:${via}:${budget}`}, 0))`,
      );
      const sameTarget = and(
        ...ownedBy(request),
        eq(toolApproval.tool, tool),
        eq(toolApproval.targetId, targetId),
        eq(toolApproval.status, "pending"),
      );

      // Duas chamadas juntas: a segunda reencontra o pedido da primeira.
      const [same] = await tx
        .select(columns)
        .from(toolApproval)
        .where(and(sameTarget, gt(toolApproval.expiresAt, sql`now()`), eq(toolApproval.stateHash, stateHash)));
      if (same) return same;

      // O vencido e o que mudou dão o lugar: nunca há dois pedidos do mesmo alvo.
      await tx.update(toolApproval).set({ status: "expired" }).where(sameTarget);

      const [pending] = await tx
        .select({ total: count() })
        .from(toolApproval)
        .where(
          and(
            eq(toolApproval.tenantId, tenantId),
            eq(toolApproval.via, via),
            via === "mcp" ? eq(toolApproval.viaId, viaId) : eq(toolApproval.userId, userId),
            ...waiting(),
          ),
        );
      if ((pending?.total ?? 0) >= maxPending) return null;

      const [row] = await tx
        .insert(toolApproval)
        .values({ ...request, expiresAt: sql`now() + make_interval(mins => ${ttlMinutes})` })
        .returning(columns);
      if (!row) throw new Error("pedido de exclusão não gravado");
      return row;
    }),

  pending: ({ tenantId, userId, via }) =>
    withTenant(tenantId, (tx) =>
      tx
        .select(columns)
        .from(toolApproval)
        .where(
          and(
            eq(toolApproval.tenantId, tenantId),
            eq(toolApproval.userId, userId),
            eq(toolApproval.via, via),
            ...waiting(),
          ),
        )
        .orderBy(toolApproval.createdAt),
    ),

  find: ({ id, tenantId, userId, via }) =>
    withTenant(tenantId, async (tx) => {
      const [row] = await tx
        .select(columns)
        .from(toolApproval)
        .where(
          and(
            eq(toolApproval.id, id),
            eq(toolApproval.tenantId, tenantId),
            eq(toolApproval.userId, userId),
            eq(toolApproval.via, via),
          ),
        );
      return row ?? null;
    }),

  /** Uma sentença só: dois cliques no mesmo pedido, um passa e o outro não acha a linha. */
  take: ({ id, stateHash, status, outcomeCode = null, ...owner }) =>
    withTenant(owner.tenantId, async (tx) => {
      const rows = await tx
        .update(toolApproval)
        .set({ status, outcomeCode, decidedAt: sql`now()` })
        .where(
          and(
            eq(toolApproval.id, id),
            ...ownedBy(owner),
            ...waiting(),
            stateHash === undefined ? undefined : eq(toolApproval.stateHash, stateHash),
          ),
        )
        .returning({ id: toolApproval.id });
      return rows.length === 1;
    }),

  settle: ({ id, tenantId, status, outcomeCode }) =>
    withTenant(tenantId, async (tx) => {
      await tx
        .update(toolApproval)
        .set({ status, outcomeCode })
        .where(
          and(
            eq(toolApproval.id, id),
            eq(toolApproval.tenantId, tenantId),
            eq(toolApproval.status, "executing"),
          ),
        );
    }),
};
