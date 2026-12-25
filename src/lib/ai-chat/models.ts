import type { AiModelRow } from "@/db/schema/ai";
import { modelPreferences } from "@/lib/ai-chat/settings-store";
import { AiError } from "@/lib/ai/errors";
import { modelRef, resolveModel } from "@/lib/ai/resolve";
import type { AiModelOption } from "@/lib/schemas/ai-chat";

export const toOption = ({ id, label, capabilities }: AiModelRow): AiModelOption => ({
  id,
  label,
  capabilities,
});

/** O modelo que responderia agora uma conversa sem escolha. `null`: falta modelo ou chave. */
export async function currentDefault(tenantId: string): Promise<AiModelOption | null> {
  try {
    const { model } = await resolveModel(
      { tenantId, surface: "app" },
      { preferences: modelPreferences },
    );
    return toOption(model);
  } catch (error) {
    if (error instanceof AiError) return null;
    throw error;
  }
}

/** `provedor:id` gravado na mensagem → rótulo do catálogo. */
export const labelsByRef = (catalog: AiModelRow[]) =>
  new Map<string, string>(catalog.map((model) => [modelRef(model), model.label]));
