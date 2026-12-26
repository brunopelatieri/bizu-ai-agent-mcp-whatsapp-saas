import { createXai } from "@ai-sdk/xai";
import { classifyFailure, readFailure } from "@/lib/ai/errors";
import { probeKey } from "@/lib/ai/probe-key";
import type { AiProviderModule } from "@/lib/ai/types";

const BASE_URL = "https://api.x.ai/v1";

const xai: AiProviderModule = {
  id: "xai",
  label: "xAI",
  envKey: "AI_XAI_API_KEY",
  createModel: ({ apiKey, modelId }) => createXai({ apiKey, baseURL: BASE_URL })(modelId),
  requestOptions: ({ model, reasoning = "low" }) => ({
    xai: {
      // O padrão do pacote pede que o provedor guarde a resposta.
      store: false,
      ...(model.capabilities.includes("reasoning") && {
        reasoningEffort: reasoning === "off" ? "none" : reasoning,
      }),
    },
  }),
  classifyError: classifyFailure,
  // Chave falsa volta como 400 `invalid-argument`, o mesmo código de pedido malformado.
  suspectsKey: (error) => [400, 401].includes(readFailure(error).status ?? 0),
  validateKey: (apiKey) => probeKey(`${BASE_URL}/api-key`, { authorization: `Bearer ${apiKey}` }),
};

export default xai;
