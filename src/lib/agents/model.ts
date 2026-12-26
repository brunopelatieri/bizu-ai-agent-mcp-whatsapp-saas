import { eq } from "drizzle-orm";
import { withTenant } from "@/db/rls";
import { aiTenantSetting } from "@/db/schema";
import { AiError } from "@/lib/ai/errors";
import { modelRef, resolveModel, type TenantModelPreferences } from "@/lib/ai/resolve";
import type { ModelRef, ResolvedModel } from "@/lib/ai/types";

/**
 * O modelo de um agente: o que a versão cita ou, sem citação, o padrão da organização (o mesmo do
 * assistente de chat). Modelo citado que não pode rodar é erro, nunca troca silenciosa: quem escreveu as
 * instruções testou com aquele.
 */
export async function resolveAgentModel(
  tenantId: string,
  reference: string | null,
): Promise<ResolvedModel> {
  const resolved = await resolveModel(
    { tenantId, surface: "app", threadModel: reference as ModelRef | null },
    { preferences: organizationDefault },
  );
  if (reference && modelRef(resolved.model) !== reference) throw new AiError("AI_NO_MODEL");

  return resolved;
}

async function organizationDefault(tenantId: string): Promise<TenantModelPreferences> {
  const [row] = await withTenant(tenantId, (tx) =>
    tx
      .select({ defaultModelId: aiTenantSetting.defaultModelId })
      .from(aiTenantSetting)
      .where(eq(aiTenantSetting.tenantId, tenantId)),
  );

  // A trava de escolha é da conversa: aqui quem escolhe é quem administra o agente.
  return { defaultModelId: row?.defaultModelId ?? null, portalModelId: null, allowModelChoice: true };
}
