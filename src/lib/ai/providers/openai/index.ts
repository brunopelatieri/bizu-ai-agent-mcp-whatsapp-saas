import { createOpenAI } from "@ai-sdk/openai";
import { classifyFailure, readFailure } from "@/lib/ai/errors";
import { probeKey } from "@/lib/ai/probe-key";
import type { AiProviderModule } from "@/lib/ai/types";

const BASE_URL = "https://api.openai.com/v1";

const openai: AiProviderModule = {
  id: "openai",
  label: "OpenAI",
  envKey: "AI_OPENAI_API_KEY",
  createModel: ({ apiKey, modelId }) => createOpenAI({ apiKey, baseURL: BASE_URL })(modelId),
  // O `dimensions` vai em cada chamada. Modelo que não aceita reduzir o tamanho recusa o pedido.
  createEmbeddingModel: ({ apiKey, modelId }) =>
    createOpenAI({ apiKey, baseURL: BASE_URL }).embeddingModel(modelId),
  requestOptions: ({ model, reasoning = "low" }) => ({
    openai: {
      // O padrão do pacote pede que o provedor guarde a resposta.
      store: false,
      // O pacote só reconhece raciocínio nos ids que ele conhece e calaria o esforço nos outros. Quem
      // decide é a capacidade do catálogo.
      ...(model.capabilities.includes("reasoning") && {
        forceReasoning: true,
        reasoningEffort: reasoning === "off" ? "none" : reasoning,
        // O padrão do pacote pede o resumo do raciocínio, que não é guardado nem mostrado.
        reasoningSummary: null,
      }),
    },
  }),
  classifyError: classifyFailure,
  suspectsKey: (error) => readFailure(error).status === 401,
  validateKey: (apiKey) => probeKey(`${BASE_URL}/models`, { authorization: `Bearer ${apiKey}` }),
};

export default openai;
