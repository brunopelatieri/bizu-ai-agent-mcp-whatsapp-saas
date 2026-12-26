import type { AiModelRow } from "@/db/schema/ai";
import { modelPreferences } from "@/lib/ai-chat/settings-store";
import type { AiSurface } from "@/lib/ai/constants";
import { AiError } from "@/lib/ai/errors";
import { modelRef, resolveModel } from "@/lib/ai/resolve";
import type { AiModelOption } from "@/lib/schemas/ai-chat";

export const toOption = ({
  id,
  label,
  capabilities,
  ownKey,
}: AiModelRow & { ownKey: boolean }): AiModelOption => ({
  id,
  label,
  capabilities,
  ownKey,
});

/**
 * O modelo que responderia agora uma conversa sem escolha. `null`: falta modelo ou chave, ou, com
 * `keyRefused`, o provedor recusou a chave da organização. Sem organização é o `/admin`.
 */
export async function currentDefault(
  tenantId: string | null,
  surface: AiSurface = tenantId === null ? "admin" : "app",
): Promise<{ defaultModel: AiModelOption | null; keyRefused: boolean }> {
  try {
    const { model, key } = await resolveModel(
      { tenantId, surface },
      { preferences: modelPreferences },
    );
    return {
      defaultModel: toOption({ ...model, ownKey: key.origin === "tenant" }),
      keyRefused: false,
    };
  } catch (error) {
    if (error instanceof AiError) {
      return { defaultModel: null, keyRefused: error.aiCode === "AI_KEY_INVALID" };
    }
    throw error;
  }
}

/** `provedor:id` gravado na mensagem → rótulo do catálogo. */
export const labelsByRef = (catalog: AiModelRow[]) =>
  new Map<string, string>(catalog.map((model) => [modelRef(model), model.label]));
