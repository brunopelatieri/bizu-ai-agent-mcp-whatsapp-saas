import type { LanguageModelUsage } from "ai";
import type { AiCostSource } from "@/lib/ai/constants";

/**
 * Cálculo de custo, sem banco e sem relógio. Dinheiro é `bigint` de **milionésimos de dólar**. O preço
 * por milhão de tokens é o mesmo número em milionésimos de dólar por token.
 */

export type ModelPrices = {
  inputUsdPerMtok: string | null;
  outputUsdPerMtok: string | null;
  cacheReadUsdPerMtok: string | null;
  cacheWriteUsdPerMtok: string | null;
};

/** `input` é o total, com o cache dentro, como o AI SDK informa; `noCache` é o que sai a preço cheio. */
export type TokenUsage = {
  input: number;
  noCache: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
};

export type StepCost = { micro: bigint | null; source: AiCostSource };

const PRICE_SCALE = 6;
const PRICE_UNIT = 10n ** BigInt(PRICE_SCALE);

/** Preço `numeric(12,6)` do catálogo em inteiro de seis casas. */
function scaledPrice(price: string) {
  const match = /^(\d+)(?:\.(\d{1,6}))?$/.exec(price);
  if (!match) throw new Error("Preço de modelo fora do formato.");

  return BigInt(match[1]) * PRICE_UNIT + BigInt((match[2] ?? "").padEnd(PRICE_SCALE, "0"));
}

const ceilDiv = (value: bigint, unit: bigint) => (value + unit - 1n) / unit;

/** Dólar (número do provedor ou do `.env`) em milionésimos, sem o ruído do ponto flutuante, para cima. */
export function usdToMicro(usd: number): bigint {
  return BigInt(Math.ceil(Number((usd * 1e6).toFixed(4))));
}

export const microToUsd = (micro: bigint) => Number(micro) / 1e6;

/** Tem preço de entrada e de saída? Sem os dois o modelo não roda com a chave da plataforma. */
export const hasPrice = (prices: ModelPrices) =>
  prices.inputUsdPerMtok !== null && prices.outputUsdPerMtok !== null;

/**
 * Custo pelos preços do catálogo, arredondado para cima; `null` sem preço. Leitura ou escrita de cache
 * sem preço sai pelo de entrada. O raciocínio já está em `output`.
 */
export function estimateCost(prices: ModelPrices, tokens: TokenUsage): bigint | null {
  if (prices.inputUsdPerMtok === null || prices.outputUsdPerMtok === null) return null;

  const input = scaledPrice(prices.inputUsdPerMtok);
  const total =
    BigInt(tokens.noCache) * input +
    BigInt(tokens.cacheRead) *
      (prices.cacheReadUsdPerMtok === null ? input : scaledPrice(prices.cacheReadUsdPerMtok)) +
    BigInt(tokens.cacheWrite) *
      (prices.cacheWriteUsdPerMtok === null ? input : scaledPrice(prices.cacheWriteUsdPerMtok)) +
    BigInt(tokens.output) * scaledPrice(prices.outputUsdPerMtok);

  return ceilDiv(total, PRICE_UNIT);
}

/** O uso informado pelo AI SDK, ou `null` se o provedor não informou entrada ou saída. */
export function readTokens(usage: LanguageModelUsage): TokenUsage | null {
  const { inputTokens, outputTokens, inputTokenDetails, outputTokenDetails } = usage;
  if (inputTokens === undefined || outputTokens === undefined) return null;

  const cacheRead = inputTokenDetails?.cacheReadTokens ?? 0;
  const cacheWrite = inputTokenDetails?.cacheWriteTokens ?? 0;

  return {
    input: inputTokens,
    noCache: inputTokenDetails?.noCacheTokens ?? Math.max(0, inputTokens - cacheRead - cacheWrite),
    cacheRead,
    cacheWrite,
    output: outputTokens,
    reasoning: outputTokenDetails?.reasoningTokens ?? 0,
  };
}

/** Caracteres por token usados na estimativa. Baixo de propósito: erra para mais custo. */
const BYTES_PER_TOKEN = 3.5;

export const tokensFromBytes = (bytes: number, bytesPerToken = BYTES_PER_TOKEN) =>
  Math.ceil(bytes / bytesPerToken);

/** Os modelos da Anthropic gastam mais tokens para o mesmo texto em português (medido na AG0, P7). */
export const bytesPerToken = ({ provider, modelId }: { provider: string; modelId: string }) =>
  provider === "anthropic" || modelId.startsWith("anthropic/") ? 2.3 : BYTES_PER_TOKEN;

export const byteLength = (value: unknown) =>
  Buffer.byteLength(typeof value === "string" ? value : (JSON.stringify(value) ?? ""), "utf8");

/** Passo que terminou sem uso informado (parada, tempo limite, erro): entrada sem cache, preço cheio. */
export const estimatedTokens = (input: number, output: number): TokenUsage => ({
  input,
  noCache: input,
  cacheRead: 0,
  cacheWrite: 0,
  output,
  reasoning: 0,
});

/** Totais de um turno: a soma dos passos. */
export type UsageTotals = {
  tokens: TokenUsage;
  /** `null`: algum passo sem preço, o que só a chave da organização permite. */
  costMicroUsd: bigint | null;
  costSource: AiCostSource | null;
  steps: number;
  toolCalls: number;
};

export const emptyTotals = (): UsageTotals => ({
  tokens: estimatedTokens(0, 0),
  costMicroUsd: 0n,
  costSource: null,
  steps: 0,
  toolCalls: 0,
});

/** Soma um passo. Um só passo estimado já faz o turno inteiro ser estimado. */
export function addStep(
  totals: UsageTotals,
  step: { tokens: TokenUsage; cost: StepCost; toolCalls: number },
): UsageTotals {
  const { tokens } = totals;

  return {
    tokens: {
      input: tokens.input + step.tokens.input,
      noCache: tokens.noCache + step.tokens.noCache,
      cacheRead: tokens.cacheRead + step.tokens.cacheRead,
      cacheWrite: tokens.cacheWrite + step.tokens.cacheWrite,
      output: tokens.output + step.tokens.output,
      reasoning: tokens.reasoning + step.tokens.reasoning,
    },
    costMicroUsd:
      totals.costMicroUsd === null || step.cost.micro === null
        ? null
        : totals.costMicroUsd + step.cost.micro,
    costSource:
      totals.costSource === "estimated" || step.cost.source === "estimated"
        ? "estimated"
        : "provider",
    steps: totals.steps + 1,
    toolCalls: totals.toolCalls + step.toolCalls,
  };
}
