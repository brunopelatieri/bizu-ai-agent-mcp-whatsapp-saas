import { describe, expect, it } from "vitest";
import {
  AiError,
  aiErrorCodes,
  classifyFailure,
  readFailure,
  releasesMessage,
} from "@/lib/ai/errors";
import { providerError } from "@/lib/ai/testing";

const SECRET = "sk-or-v1-NAO-PODE-VAZAR";

describe("classifyFailure", () => {
  it.each([
    [401, "", "AI_KEY_INVALID"],
    [402, "", "AI_NO_CREDIT"],
    [403, "", "AI_ERROR"],
    [403, '{"error":{"message":"Input was flagged by moderation"}}', "AI_REFUSED"],
    [403, '{"error":{"metadata":{"limit_source":"key"}}}', "AI_NO_CREDIT"],
    [404, "", "AI_ERROR"],
    [408, "", "AI_PROVIDER_UNAVAILABLE"],
    [400, '{"error":{"code":"context_length_exceeded"}}', "AI_CONTEXT_TOO_LONG"],
    [413, "", "AI_CONTEXT_TOO_LONG"],
    [429, "", "AI_PROVIDER_UNAVAILABLE"],
    [429, '{"error":{"code":"insufficient_quota"}}', "AI_NO_CREDIT"],
    [400, '{"error":{"message":"Your credit balance is too low"}}', "AI_NO_CREDIT"],
    [500, "", "AI_PROVIDER_UNAVAILABLE"],
    [529, "", "AI_PROVIDER_UNAVAILABLE"],
    [400, "", "AI_ERROR"],
  ] as const)("HTTP %i com corpo %j vira %s", (status, body, code) => {
    expect(classifyFailure(providerError(status, body))).toBe(code);
  });

  it("lê o erro que chega como pedaço dentro de uma resposta 200", () => {
    expect(classifyFailure({ type: "overloaded_error", message: "Overloaded" })).toBe(
      "AI_PROVIDER_UNAVAILABLE",
    );
    expect(classifyFailure({ code: 502, message: "Provider returned error" })).toBe(
      "AI_PROVIDER_UNAVAILABLE",
    );
    expect(classifyFailure({ error: { code: "429", message: "slow down" } })).toBe(
      "AI_PROVIDER_UNAVAILABLE",
    );
  });

  it("falha de rede é indisponibilidade; o que não se reconhece é erro", () => {
    expect(classifyFailure(new TypeError("fetch failed"))).toBe("AI_PROVIDER_UNAVAILABLE");
    expect(classifyFailure(new Error("algo inesperado"))).toBe("AI_ERROR");
    expect(classifyFailure(undefined)).toBe("AI_ERROR");
  });

  it("abre o erro embrulhado pela repetição do AI SDK", () => {
    expect(readFailure({ lastError: providerError(503) }).status).toBe(503);
  });
});

describe("AiError", () => {
  it("nenhum texto de erro cita o provedor e todo código tem status HTTP", () => {
    for (const code of aiErrorCodes) {
      const error = new AiError(code);
      expect(error.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(error) + error.message).not.toMatch(/openai|anthropic|router|sk-/i);
    }
  });

  it("o teto do dia e o do turno têm o mesmo código e textos diferentes", () => {
    expect(new AiError("AI_BUDGET_REACHED").message).toMatch(/amanhã/);
    expect(new AiError("AI_BUDGET_REACHED", { beforeFirstChunk: false }).message).toMatch(
      /interrompida/,
    );
  });

  it("não guarda o erro original", () => {
    const original = providerError(500, SECRET, SECRET);
    const error = new AiError(classifyFailure(original));

    expect(error.cause).toBeUndefined();
    expect(JSON.stringify(error) + error.stack).not.toContain(SECRET);
  });
});

describe("releasesMessage", () => {
  it("só a falha antes do primeiro pedaço devolve a vaga", () => {
    expect(releasesMessage(new AiError("AI_PROVIDER_UNAVAILABLE"))).toBe(true);
    expect(releasesMessage(new Error("falha do Bizu"))).toBe(true);
    expect(releasesMessage(new AiError("AI_TIMEOUT"))).toBe(false);
    expect(
      releasesMessage(new AiError("AI_PROVIDER_UNAVAILABLE", { beforeFirstChunk: false })),
    ).toBe(false);
  });
});
