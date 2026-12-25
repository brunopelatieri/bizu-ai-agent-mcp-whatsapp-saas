import { eq, like } from "drizzle-orm";
import type postgres from "postgres";
import { withPlatformData, withPlatformScope } from "@/db/rls";
import { aiModel, aiUsage } from "@/db/schema";
import { resetBudgetCache } from "@/lib/ai/budget";
import { resetCatalogCache } from "@/lib/ai/catalog";
import { getEnv } from "@/lib/env";
import { asPlatform, cleanUpBilling, createPlanRow, ensureSubscription } from "./billing-helpers";
import { cleanUp } from "./tenant-helpers";

/** Apoio dos testes da camada de modelo. */

/** Troca variáveis já lidas por `getEnv()`; devolve a função que restaura. */
export function overrideEnv(values: Partial<ReturnType<typeof getEnv>>) {
  const env = getEnv();
  const before = Object.fromEntries(
    Object.keys(values).map((key) => [key, env[key as keyof typeof env]]),
  );
  Object.assign(env, values);

  return () => Object.assign(env, before);
}

export async function tenantWithLimit(
  owner: postgres.Sql,
  tenantId: string,
  limit: number | null | undefined,
  { features = ["ai_chat"], status = "active" }: { features?: string[]; status?: string } = {},
) {
  const plan = await createPlanRow(owner, {
    isFree: false,
    limits: limit === undefined ? {} : { ai_messages_month: limit },
    features,
  });
  await ensureSubscription(owner, tenantId, plan.id, status);
}

/** Marca os modelos de teste: só eles, e o uso deles, saem na limpeza. O banco pode ter dados reais. */
export const TEST_MODEL = "test-ia/";

/** Apaga o que os testes criaram e devolve a marca de padrão a quem a tinha. */
export async function clearAi(defaultModelId: string | null = null) {
  await withPlatformScope("limpeza de teste", async (tx) => {
    await tx.delete(aiUsage).where(like(aiUsage.modelId, `${TEST_MODEL}%`));
    await tx.delete(aiModel).where(like(aiModel.modelId, `${TEST_MODEL}%`));
    if (defaultModelId) {
      await tx.update(aiModel).set({ isDefault: true }).where(eq(aiModel.id, defaultModelId));
    }
  });
  resetBudgetCache();
  resetCatalogCache();
}

export async function currentDefaultModel(): Promise<string | null> {
  const [row] = await withPlatformData((tx) =>
    tx.select({ id: aiModel.id }).from(aiModel).where(eq(aiModel.isDefault, true)),
  );
  return row?.id ?? null;
}

export async function removeTenants(owner: postgres.Sql, ids: string[]) {
  await cleanUpBilling(owner);
  await asPlatform(owner, (tx) => tx`delete from organization where id in ${tx(ids)}`);
  await cleanUp(owner);
}
