import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { classifyFailure, readFailure } from "@/lib/ai/errors";
import { probeKey } from "@/lib/ai/probe-key";
import type { AiProviderModule } from "@/lib/ai/types";
import { usdToMicro } from "@/lib/ai/usage";

const BASE_URL = "https://openrouter.ai/api/v1";

const openrouter: AiProviderModule = {
  id: "openrouter",
  label: "OpenRouter",
  envKey: "AI_OPENROUTER_API_KEY",
  createModel: ({ apiKey, modelId }) => createOpenRouter({ apiKey, baseURL: BASE_URL })(modelId),
  createEmbeddingModel: ({ apiKey, modelId, dimensions }) =>
    createOpenRouter({ apiKey, baseURL: BASE_URL }).textEmbeddingModel(modelId, {
      // O pacote ignora a opção `dimensions` da chamada: o tamanho só chega pelo corpo.
      extraBody: { dimensions },
      // A mesma regra da conversa: só fornecedor que não guarda nem treina com os dados.
      provider: { data_collection: "deny" },
    }),
  requestOptions: ({ model, hasTools, tenantTag, reasoning = "low" }) => ({
    openrouter: {
      provider: {
        // Só fornecedor que não guarda nem treina com os dados. Sem isto o padrão é `allow`.
        data_collection: "deny",
        ...(hasTools && { require_parameters: true }),
      },
      // Vem ligado em modelo de janela pequena e corta o meio do texto sem aviso.
      plugins: [{ id: "context-compression", enabled: false }],
      ...(tenantTag && { user: tenantTag }),
      ...(model.capabilities.includes("reasoning") && {
        reasoning: { effort: reasoning === "off" ? "none" : reasoning },
      }),
    },
  }),
  cacheMark: { openrouter: { cacheControl: { type: "ephemeral" } } },
  classifyError: classifyFailure,
  suspectsKey: (error) => readFailure(error).status === 401,
  // `/models` responde 200 a qualquer texto; `/key` exige a chave.
  validateKey: (apiKey) => probeKey(`${BASE_URL}/key`, { authorization: `Bearer ${apiKey}` }),
  readCost(providerMetadata) {
    const metadata = providerMetadata as { openrouter?: { usage?: { cost?: unknown } } } | undefined;
    const cost = metadata?.openrouter?.usage?.cost;

    // Zero não é aceito como medida: com chave de terceiros ligada no painel do OpenRouter, o custo do
    // fornecedor fica fora deste campo. O preço do catálogo decide.
    return typeof cost === "number" && cost > 0 ? usdToMicro(cost) : null;
  },
};

export default openrouter;
