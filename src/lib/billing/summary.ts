import { AGENTS_FEATURE, agentLimitMetrics } from "@/lib/billing/constants";
import { planApplies } from "@/lib/billing/features";
import { type BillingState, billingState } from "@/lib/billing/state";
import { loadTenantPlan } from "@/lib/billing/subscription";
import { daysLeft } from "@/lib/billing/trial";
import type { TenantAccessMode, TenantStatus } from "@/db/schema/tenant";

/** O que a interface precisa saber da cobrança do tenant ativo (`GET /api/me`). */
export type BillingSummary = {
  state: BillingState;
  plan: { slug: string; name: string; isFree: boolean } | null;
  /** ISO 8601; só em `trialing`. */
  trialEndsAt: string | null;
  /** Dias inteiros até o fim do trial; só em `trialing`. */
  trialDaysLeft: number | null;
  /** Fim da carência (ISO 8601); só em `past_due`. */
  graceUntil: string | null;
};

export type TenantBilling = {
  billing: BillingSummary;
  /** Features do plano. */
  features: string[];
  /**
   * Só os limites definidos; chave ausente = ilimitado, menos `ai_messages_month`, sempre presente, e
   * os dos agentes, presentes quando o plano tem a feature `agents` (ausente = 0).
   */
  limits: Record<string, number>;
};

export async function loadTenantBilling(
  tenant: { id: string; status: TenantStatus; accessMode: TenantAccessMode },
  now = new Date(),
): Promise<TenantBilling> {
  const current = await loadTenantPlan(tenant.id);
  const state = billingState({
    status: tenant.status,
    accessMode: tenant.accessMode,
    subscriptionStatus: current?.subscription.status ?? null,
  });
  // Assinatura encerrada não dá as features do plano, mesmo antes do `read_only` chegar.
  const applies = planApplies(state, current?.subscription.status ?? null);
  const trialEndsAt =
    state === "trialing" ? (current?.subscription.trialEndsAt ?? null) : null;

  const limits = Object.fromEntries(
    Object.entries(current?.plan.limits ?? {}).flatMap(([metric, value]) =>
      typeof value === "number" ? [[metric, value]] : [],
    ),
  );

  const features = applies ? (current?.plan.features ?? []) : [];
  const agentLimits = features.includes(AGENTS_FEATURE)
    ? Object.fromEntries(agentLimitMetrics.map((metric) => [metric, limits[metric] ?? 0]))
    : {};

  return {
    billing: {
      state,
      plan: current && {
        slug: current.plan.slug,
        name: current.plan.name,
        isFree: current.plan.isFree,
      },
      trialEndsAt: trialEndsAt?.toISOString() ?? null,
      trialDaysLeft: trialEndsAt ? daysLeft(now, trialEndsAt) : null,
      graceUntil:
        state === "past_due"
          ? (current?.subscription.graceUntil?.toISOString() ?? null)
          : null,
    },
    features,
    // Na IA, ausente é zero: a chave vem sempre, para a tela nunca a ler como ilimitada.
    limits: {
      ...(state === "locked" ? {} : limits),
      ai_messages_month: applies ? (limits.ai_messages_month ?? 0) : 0,
      ...agentLimits,
    },
  };
}
