import { AiError } from "@/lib/ai/errors";
import { usdToMicro } from "@/lib/ai/usage";
import { type PlatformSpend, readPlatformSpend, utcDayStart } from "@/lib/ai/usage-store";
import { getEnv } from "@/lib/env";

/**
 * Tetos em dinheiro das chaves da plataforma: o do dia, a fatia de uma organização e o do turno. A cota
 * de mensagens do plano mora em `usage-store.ts`. É rede de segurança, não contador exato: turnos
 * simultâneos podem passar do teto em até (turnos em curso × `AI_TURN_BUDGET_USD`).
 */

const CACHE_MS = 15_000;
let cached: { day: number; readAt: number; spend: PlatformSpend } | undefined;

/** A soma do dia, com cache de 15 s. `fresh` relê do banco: é o que o turno em curso usa. */
export async function platformSpendToday({ fresh = false } = {}): Promise<PlatformSpend> {
  const now = new Date();
  const day = utcDayStart(now).getTime();

  if (!fresh && cached?.day === day && now.getTime() - cached.readAt < CACHE_MS) {
    return cached.spend;
  }

  const spend = await readPlatformSpend(now);
  cached = { day, readAt: now.getTime(), spend };

  return spend;
}

export function resetBudgetCache() {
  cached = undefined;
}

/** O teto do dia e o quanto dele cabe a uma organização. */
export function dailyCeilings() {
  const { AI_DAILY_BUDGET_USD, AI_TENANT_DAILY_SHARE_PCT } = getEnv();
  const total = usdToMicro(AI_DAILY_BUDGET_USD);

  return { total, perTenant: (total * BigInt(AI_TENANT_DAILY_SHARE_PCT)) / 100n };
}

export const turnCeiling = () => usdToMicro(getEnv().AI_TURN_BUDGET_USD);

/** O teto do dia, ou a fatia da organização, já foi atingido? O `/admin` (sem tenant) só tem o total. */
export async function dailyBudgetReached(
  tenantId: string | null,
  options?: { fresh?: boolean },
): Promise<boolean> {
  const ceilings = dailyCeilings();
  if (ceilings.total <= 0n) return true;

  const spend = await platformSpendToday(options);
  if (spend.total >= ceilings.total) return true;

  return tenantId !== null && (spend.byTenant.get(tenantId) ?? 0n) >= ceilings.perTenant;
}

/** Antes do turno, só com a chave da plataforma. Lança `AI_BUDGET_REACHED`. */
export async function assertDailyBudget(tenantId: string | null) {
  if (await dailyBudgetReached(tenantId)) throw new AiError("AI_BUDGET_REACHED");
}
