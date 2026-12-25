import { withPlatformData } from "@/db/rls";
import { aiModel } from "@/db/schema";
import { getEnv } from "@/lib/env";

/**
 * Modelo inicial de desenvolvimento: `AI_SEED_MODEL`, só com o catálogo vazio. Preço e janela não se
 * adivinham: nasce **sem preço**, e a chave da plataforma o recusa até o proprietário informar o preço
 * em `/admin/ia`. A janela é um valor baixo e seguro, para corrigir na mesma tela.
 */
export async function seedAiModel(): Promise<boolean> {
  const reference = getEnv().AI_SEED_MODEL;
  if (!reference) return false;

  const separator = reference.indexOf(":");
  const modelId = reference.slice(separator + 1);

  return withPlatformData(async (tx) => {
    const [existing] = await tx.select({ id: aiModel.id }).from(aiModel).limit(1);
    if (existing) return false;

    await tx.insert(aiModel).values({
      provider: reference.slice(0, separator),
      modelId,
      label: modelId,
      isDefault: true,
      capabilities: ["tools"],
      contextTokens: 32_000,
      maxOutputTokens: 4_096,
    });

    return true;
  });
}
