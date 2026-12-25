import { and, count, eq, ne, sql } from "drizzle-orm";
import { type Tx, withTenant } from "@/db/rls";
import { agent, agentUsageMonth } from "@/db/schema";
import { type AgentLimitMetric, agentLimitMetrics, LIMIT_LABELS } from "@/lib/billing/constants";
import { loadEffectivePlan } from "@/lib/billing/features";
import { TenantRuleError } from "@/lib/tenant/errors";

/**
 * Limites do plano dos agentes (A35). **Ausente vale zero**, e plano que não vale mais também:
 * por isso não passam por `checkLimit`. As execuções e respostas do mês (`agent_usage_month`) são
 * contadas a partir da AG2.
 */

export type AgentLimits = Record<AgentLimitMetric, number>;

export async function loadAgentLimits(tenantId: string): Promise<AgentLimits> {
  const plan = await loadEffectivePlan(tenantId);

  return Object.fromEntries(
    agentLimitMetrics.map((metric) => [metric, plan?.limits[metric] ?? 0]),
  ) as AgentLimits;
}

/** Mês civil em UTC, `AAAA-MM`. */
export const usagePeriod = (now = new Date()) => now.toISOString().slice(0, 7);

/** Agentes que contam no limite: os não arquivados da organização. */
export async function countAgents(tx: Tx, tenantId: string) {
  const [row] = await tx
    .select({ total: count() })
    .from(agent)
    .where(and(eq(agent.tenantId, tenantId), ne(agent.status, "archived")));

  return row?.total ?? 0;
}

/** A chave da trava do limite `agents` (os testes a seguram por ela). */
export const agentSlotLockKey = (tenantId: string) => `limit:${tenantId}:agents`;

/**
 * Trava o limite `agents` da organização até o fim da transação, confere e deixa `run` gravar pela
 * mesma transação: duas criações simultâneas não passam juntas pela última vaga. É a trava mais
 * externa do projeto; o plano é lido **antes** de abrir a transação.
 */
export async function withAgentSlot<T>(tenantId: string, run: (tx: Tx) => Promise<T>): Promise<T> {
  const limit = (await loadAgentLimits(tenantId)).agents;

  return withTenant(tenantId, async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${agentSlotLockKey(tenantId)}, 0))`,
    );

    if ((await countAgents(tx, tenantId)) >= limit) {
      throw new TenantRuleError(
        403,
        "PLAN_LIMIT_REACHED",
        `Seu plano permite até ${limit} ${LIMIT_LABELS.agents}. Mude de plano para continuar.`,
      );
    }

    return run(tx);
  });
}

export async function readMonthlyUsage(tenantId: string, period = usagePeriod()) {
  return withTenant(tenantId, async (tx) => {
    const [row] = await tx
      .select({ runs: agentUsageMonth.runs, replies: agentUsageMonth.replies })
      .from(agentUsageMonth)
      .where(and(eq(agentUsageMonth.tenantId, tenantId), eq(agentUsageMonth.period, period)));

    return { period, runs: row?.runs ?? 0, replies: row?.replies ?? 0 };
  });
}
