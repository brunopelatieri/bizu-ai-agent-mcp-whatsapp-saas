import { eq } from "drizzle-orm";
import { getDb } from "@/db";
import { organization } from "@/db/schema";
import type { SubscriptionStatus } from "@/db/schema/billing";
import { type BillingState, billingState } from "@/lib/billing/state";
import { loadTenantPlan, type TenantPlan } from "@/lib/billing/subscription";

/** Situações da assinatura em que o plano escolhido não vale: um checkout abandonado nasce `expired`. */
const ENDED: readonly SubscriptionStatus[] = ["expired", "canceled", "unpaid", "paused"];

/**
 * O plano da assinatura vale agora? Regra única de `/api/me` e de `hasFeature`: a interface e o
 * servidor não podem discordar.
 */
export function planApplies(state: BillingState, status: SubscriptionStatus | null) {
  return state !== "locked" && !(status && ENDED.includes(status));
}

/**
 * O plano que dá direitos ao tenant, ou `null`: sem assinatura, com ela encerrada, com a organização
 * suspensa ou inexistente. Quem depende dele falha fechado.
 */
export async function loadEffectivePlan(tenantId: string): Promise<TenantPlan["plan"] | null> {
  const [tenant] = await getDb()
    .select({ status: organization.status, accessMode: organization.accessMode })
    .from(organization)
    .where(eq(organization.id, tenantId));
  if (!tenant) return null;

  const current = await loadTenantPlan(tenantId);
  if (!current) return null;

  const state = billingState({
    ...tenant,
    subscriptionStatus: current.subscription.status,
  });

  return planApplies(state, current.subscription.status) ? current.plan : null;
}

/** O plano do tenant tem a feature? Lido do banco a cada chamada: tirar do plano vale na hora. */
export async function hasFeature(tenantId: string, feature: string): Promise<boolean> {
  return (await loadEffectivePlan(tenantId))?.features.includes(feature) ?? false;
}
