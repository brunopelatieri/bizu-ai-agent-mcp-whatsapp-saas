import { createGoogle } from "@ai-sdk/google";
import { classifyFailure, readFailure } from "@/lib/ai/errors";
import { probeKey } from "@/lib/ai/probe-key";
import type { AiProviderModule } from "@/lib/ai/types";

const BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

/** Chave falsa volta como 400 com `API_KEY_INVALID` no corpo, e não 401. */
function keyRefused(error: unknown) {
  const { status, text } = readFailure(error);

  return status === 401 || (status === 400 && text.includes("API_KEY_INVALID"));
}

const google: AiProviderModule = {
  id: "google",
  label: "Google",
  envKey: "AI_GOOGLE_API_KEY",
  createModel: ({ apiKey, modelId }) => createGoogle({ apiKey, baseURL: BASE_URL })(modelId),
  createEmbeddingModel: ({ apiKey, modelId }) =>
    createGoogle({ apiKey, baseURL: BASE_URL }).embeddingModel(modelId),
  embeddingOptions: ({ kind }) => ({
    google: { taskType: kind === "query" ? "RETRIEVAL_QUERY" : "RETRIEVAL_DOCUMENT" },
  }),
  requestOptions: ({ model, reasoning = "low" }) => ({
    google: model.capabilities.includes("reasoning")
      ? // O Google não desliga o raciocínio: `minimal` é o menor.
        { thinkingConfig: { thinkingLevel: reasoning === "off" ? "minimal" : reasoning } }
      : {},
  }),
  classifyError: (error) => (keyRefused(error) ? "AI_KEY_INVALID" : classifyFailure(error)),
  suspectsKey: keyRefused,
  validateKey: (apiKey) => probeKey(`${BASE_URL}/models?pageSize=1`, { "x-goog-api-key": apiKey }),
};

export default google;
