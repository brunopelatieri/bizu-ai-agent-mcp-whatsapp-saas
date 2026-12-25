import type { LanguageModelUsage } from "ai";
import { describe, expect, it } from "vitest";
import {
  addStep,
  emptyTotals,
  estimateCost,
  estimatedTokens,
  hasPrice,
  readTokens,
  tokensFromBytes,
  usdToMicro,
} from "@/lib/ai/usage";

const prices = {
  inputUsdPerMtok: "0.100000",
  outputUsdPerMtok: "0.500000",
  cacheReadUsdPerMtok: "0.010000",
  cacheWriteUsdPerMtok: "0.125000",
};

const usage = (value: Partial<LanguageModelUsage>) => value as LanguageModelUsage;

describe("estimateCost", () => {
  it("cobra o cache uma vez só, a saída inteira e arredonda para cima", () => {
    const tokens = readTokens(
      usage({
        inputTokens: 10_000,
        inputTokenDetails: { noCacheTokens: 2_000, cacheReadTokens: 7_000, cacheWriteTokens: 1_000 },
        outputTokens: 300,
        outputTokenDetails: { textTokens: 100, reasoningTokens: 200 },
      }),
    );

    // 2000×0,10 + 7000×0,01 + 1000×0,125 + 300×0,50 = 200 + 70 + 125 + 150
    expect(estimateCost(prices, tokens ?? estimatedTokens(0, 0))).toBe(545n);
    expect(estimateCost(prices, estimatedTokens(1, 0))).toBe(1n);
    expect(estimateCost(prices, estimatedTokens(0, 0))).toBe(0n);
  });

  it("cache sem preço sai pelo preço de entrada", () => {
    const tokens = { ...estimatedTokens(0, 0), cacheRead: 100, cacheWrite: 100 };
    const partial = { ...prices, cacheReadUsdPerMtok: null, cacheWriteUsdPerMtok: null };

    expect(estimateCost(partial, tokens)).toBe(20n);
  });

  it("não perde precisão em preço alto e muitos tokens", () => {
    const high = { ...prices, inputUsdPerMtok: "999999.999999", outputUsdPerMtok: "0" };

    expect(estimateCost(high, estimatedTokens(2_000_000_000, 0))).toBe(1_999_999_999_998_000n);
  });

  it("sem preço de entrada ou de saída não há custo", () => {
    expect(estimateCost({ ...prices, inputUsdPerMtok: null }, estimatedTokens(1, 1))).toBeNull();
    expect(estimateCost({ ...prices, outputUsdPerMtok: null }, estimatedTokens(1, 1))).toBeNull();
    expect(hasPrice({ ...prices, outputUsdPerMtok: null })).toBe(false);
    expect(hasPrice({ ...prices, inputUsdPerMtok: "0.000000" })).toBe(true);
  });
});

describe("readTokens", () => {
  it("sem entrada ou saída informada não há medida", () => {
    expect(readTokens(usage({ inputTokens: 10 }))).toBeNull();
    expect(readTokens(usage({ outputTokens: 10 }))).toBeNull();
  });

  it("sem o detalhe, o que não é cache é o resto", () => {
    expect(
      readTokens(
        usage({
          inputTokens: 100,
          outputTokens: 1,
          inputTokenDetails: {
            noCacheTokens: undefined,
            cacheReadTokens: 30,
            cacheWriteTokens: undefined,
          },
        }),
      ),
    ).toMatchObject({ noCache: 70, cacheRead: 30, cacheWrite: 0 });
  });
});

describe("usdToMicro", () => {
  it("tira o ruído do ponto flutuante e arredonda para cima", () => {
    expect(usdToMicro(0.000033)).toBe(33n);
    expect(usdToMicro(0.1 + 0.2)).toBe(300_000n);
    expect(usdToMicro(0.0000001)).toBe(1n);
    expect(usdToMicro(0)).toBe(0n);
  });
});

describe("totais do turno", () => {
  const step = (micro: bigint | null, source: "provider" | "estimated") => ({
    tokens: estimatedTokens(10, 5),
    cost: { micro, source },
    toolCalls: 1,
  });

  it("um passo estimado torna o turno estimado", () => {
    const totals = addStep(addStep(emptyTotals(), step(10n, "provider")), step(5n, "estimated"));

    expect(totals).toMatchObject({
      costMicroUsd: 15n,
      costSource: "estimated",
      steps: 2,
      toolCalls: 2,
      tokens: { input: 20, output: 10 },
    });
    expect(addStep(emptyTotals(), step(10n, "provider")).costSource).toBe("provider");
  });

  it("um passo sem preço deixa o custo desconhecido até o fim", () => {
    const totals = addStep(addStep(emptyTotals(), step(null, "estimated")), step(5n, "provider"));

    expect(totals.costMicroUsd).toBeNull();
  });
});

it("estima tokens para mais", () => {
  expect(tokensFromBytes(7)).toBe(2);
  expect(tokensFromBytes(8)).toBe(3);
});
