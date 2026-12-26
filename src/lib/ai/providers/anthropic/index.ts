import { createAnthropic } from "@ai-sdk/anthropic";
import { classifyFailure, readFailure } from "@/lib/ai/errors";
import { probeKey } from "@/lib/ai/probe-key";
import type { AiProviderModule } from "@/lib/ai/types";

const BASE_URL = "https://api.anthropic.com/v1";

const anthropic: AiProviderModule = {
  id: "anthropic",
  label: "Anthropic",
  envKey: "AI_ANTHROPIC_API_KEY",
  createModel: ({ apiKey, modelId }) => createAnthropic({ apiKey, baseURL: BASE_URL })(modelId),
  requestOptions: ({ model, reasoning = "low" }) => ({
    anthropic: !model.capabilities.includes("reasoning")
      ? {}
      : reasoning === "off"
        ? { thinking: { type: "disabled" } }
        : { thinking: { type: "adaptive" }, effort: reasoning },
  }),
  // A lista de ferramentas vem antes das instruções no pedido: esta marca cobre as duas.
  cacheMark: { anthropic: { cacheControl: { type: "ephemeral" } } },
  classifyError: classifyFailure,
  suspectsKey: (error) => readFailure(error).status === 401,
  validateKey: (apiKey) =>
    probeKey(`${BASE_URL}/models?limit=1`, {
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    }),
};

export default anthropic;
