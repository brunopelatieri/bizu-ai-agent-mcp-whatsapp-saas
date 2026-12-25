import { describe, expect, it } from "vitest";
import { createAiModelSchema, updateAiModelSchema } from "@/lib/schemas/ai";

const identity = { password: "senha" };

describe("contratos do catálogo de modelos", () => {
  it("a edição parcial não inventa campo: só vai o que foi enviado", () => {
    const parsed = updateAiModelSchema.parse({ enabled: false, identity });

    expect(Object.keys(parsed).sort()).toEqual(["enabled", "identity"]);
  });

  it("no cadastro, sem tipo nem tamanho de vetor, é um modelo de conversa", () => {
    const parsed = createAiModelSchema.parse({
      provider: "openai",
      modelId: "m",
      label: "M",
      enabled: true,
      isDefault: false,
      capabilities: [],
      contextTokens: 1,
      maxOutputTokens: 1,
      inputUsdPerMtok: null,
      outputUsdPerMtok: null,
      cacheReadUsdPerMtok: null,
      cacheWriteUsdPerMtok: null,
      fallbackModelId: null,
      portalAllowed: false,
      identity,
    });

    expect(parsed).toMatchObject({ kind: "chat", dimensions: null });
  });
});
