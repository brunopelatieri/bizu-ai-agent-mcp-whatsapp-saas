import { randomUUID } from "node:crypto";
import { MockEmbeddingModelV4, MockLanguageModelV4, simulateReadableStream } from "ai/test";
import type { AiModelRow } from "@/db/schema/ai";
import type { AiKeyOrigin } from "@/lib/ai/constants";
import { classifyFailure, readFailure } from "@/lib/ai/errors";
import type { AiKey } from "@/lib/ai/keys";
import type { AiProviderModule, KeyCheck, ResolvedModel } from "@/lib/ai/types";

/**
 * Provedor de mentira para os testes: nenhuma rede, nenhuma chave. Cada chamada ao modelo consome uma
 * fala do roteiro, na ordem. Só testes importam este arquivo.
 */

type ModelStreamResult = Awaited<ReturnType<MockLanguageModelV4["doStream"]>>;
type ModelPart = ModelStreamResult["stream"] extends ReadableStream<infer Part> ? Part : never;
type FinishReason = Extract<ModelPart, { type: "finish" }>["finishReason"]["unified"];

export type FakeUsage = { input?: number; cacheRead?: number; output?: number };

type Reply = {
  text?: string;
  reasoning?: string;
  /** Chamadas de ferramenta: nome e entrada. */
  tools?: Array<{ name: string; input?: unknown }>;
  finish?: FinishReason;
  /** `null`: o provedor não informa o uso. */
  usage?: FakeUsage | null;
  /** Custo informado pelo provedor (`readCost`), em milionésimos de dólar. */
  reportedCost?: number;
  /** Erro no meio da resposta, depois do texto. */
  errorAfter?: unknown;
  /** Pausa entre os pedaços. */
  delayMs?: number;
  /** Depois do texto, fica calado até ser abortado. */
  hang?: boolean;
};

/** Uma fala do roteiro: uma resposta, um erro lançado na abertura ou uma espera sem fim. */
export type FakeTurn = Reply | { throws: unknown } | { silent: true };

/** Erro com a forma de um `APICallError`, com conteúdo que nunca pode vazar. */
export function providerError(statusCode: number, responseBody = "", message = "falha") {
  return Object.assign(new Error(message), {
    name: "AI_APICallError",
    statusCode,
    responseBody,
    requestBodyValues: { messages: ["CONVERSA-SECRETA"] },
  });
}

function partsOf(reply: Reply): ModelPart[] {
  const parts: ModelPart[] = [{ type: "stream-start", warnings: [] }];

  if (reply.reasoning) {
    parts.push(
      { type: "reasoning-start", id: "r" },
      { type: "reasoning-delta", id: "r", delta: reply.reasoning },
      { type: "reasoning-end", id: "r" },
    );
  }
  if (reply.text !== undefined) {
    parts.push({ type: "text-start", id: "t" });
    for (const word of reply.text.match(/\S+\s*|\s+/g) ?? []) {
      parts.push({ type: "text-delta", id: "t", delta: word });
    }
    parts.push({ type: "text-end", id: "t" });
  }
  for (const { name, input } of reply.tools ?? []) {
    parts.push({
      type: "tool-call",
      toolCallId: randomUUID(),
      toolName: name,
      input: JSON.stringify(input ?? {}),
    });
  }
  if (reply.errorAfter !== undefined) return [...parts, { type: "error", error: reply.errorAfter }];

  const usage = reply.usage === null ? null : (reply.usage ?? {});
  const input = usage ? (usage.input ?? 100) : undefined;
  const cacheRead = usage ? (usage.cacheRead ?? 0) : undefined;
  const output = usage ? (usage.output ?? 10) : undefined;
  const unified = reply.finish ?? (reply.tools ? "tool-calls" : "stop");

  parts.push({
    type: "finish",
    finishReason: { unified, raw: unified },
    usage: {
      inputTokens: {
        total: input,
        noCache: input === undefined ? undefined : input - (cacheRead ?? 0),
        cacheRead,
        cacheWrite: usage ? 0 : undefined,
      },
      outputTokens: { total: output, text: output, reasoning: usage ? 0 : undefined },
    },
    ...(reply.reportedCost !== undefined && {
      providerMetadata: { fake: { cost: reply.reportedCost } },
    }),
  });

  return parts;
}

function streamOf(reply: Reply, signal: AbortSignal | undefined): ReadableStream<ModelPart> {
  const parts = partsOf(reply);
  if (!reply.hang) {
    return simulateReadableStream({
      chunks: parts,
      initialDelayInMs: null,
      chunkDelayInMs: reply.delayMs ?? null,
    });
  }

  return new ReadableStream({
    start(controller) {
      for (const part of parts) if (part.type !== "finish") controller.enqueue(part);
      signal?.addEventListener("abort", () => controller.error(signal.reason), { once: true });
    },
  });
}

export type FakeProvider = AiProviderModule & {
  /** O que cada chamada ao modelo recebeu. */
  calls: Array<{ modelId: string; apiKey: string; options: Parameters<MockLanguageModelV4["doStream"]>[0] }>;
  keyChecks: number;
};

export function fakeProvider(
  script: FakeTurn[],
  { id = "fake", keyCheck = "ok" as KeyCheck, cacheMark }: {
    id?: string;
    keyCheck?: KeyCheck;
    cacheMark?: AiProviderModule["cacheMark"];
  } = {},
): FakeProvider {
  const queue = [...script];
  const provider: FakeProvider = {
    id,
    label: "Provedor de teste",
    envKey: "AI_OPENROUTER_API_KEY",
    calls: [],
    keyChecks: 0,
    cacheMark,
    createModel: ({ apiKey, modelId }) =>
      new MockLanguageModelV4({
        provider: id,
        modelId,
        doStream: async (options) => {
          provider.calls.push({ modelId, apiKey, options });
          const turn = queue.shift();
          if (!turn) throw new Error("roteiro do provedor de teste acabou");
          if ("throws" in turn) throw turn.throws;
          if ("silent" in turn) {
            return new Promise<never>((_resolve, reject) => {
              options.abortSignal?.addEventListener("abort", () =>
                reject(options.abortSignal?.reason),
              );
            });
          }
          return { stream: streamOf(turn, options.abortSignal) };
        },
      }),
    requestOptions: () => ({}),
    classifyError: classifyFailure,
    suspectsKey: (error) => readFailure(error).status === 401,
    validateKey: async () => {
      provider.keyChecks += 1;
      return keyCheck;
    },
    readCost: (metadata) => {
      const cost = (metadata as { fake?: { cost?: number } } | undefined)?.fake?.cost;
      return cost === undefined ? null : BigInt(cost);
    },
  };

  return provider;
}

export const fakeKey = (
  origin: AiKeyOrigin = "platform",
  provider = "fake",
  secret = "chave-secreta-de-teste",
): AiKey => ({ origin, provider, reveal: () => secret });

/** Modelo com preço redondo: 1 e 10 milionésimos de dólar por token de entrada e de saída. */
export const fakeModel = (values: Partial<AiModelRow> = {}): AiModelRow => ({
  id: randomUUID(),
  provider: "fake",
  modelId: "modelo-de-teste",
  label: "Modelo de teste",
  kind: "chat",
  enabled: true,
  isDefault: false,
  capabilities: ["tools"],
  contextTokens: 32_000,
  maxOutputTokens: 4_096,
  dimensions: null,
  inputUsdPerMtok: "1.000000",
  outputUsdPerMtok: "10.000000",
  cacheReadUsdPerMtok: null,
  cacheWriteUsdPerMtok: null,
  fallbackModelId: null,
  portalAllowed: false,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...values,
});

export const fakeResolved = (
  provider: AiProviderModule,
  values: Partial<ResolvedModel> = {},
): ResolvedModel => ({
  model: fakeModel({ provider: provider.id }),
  provider,
  key: fakeKey("platform", provider.id),
  surface: "app",
  tenantId: "11111111-1111-4111-8111-111111111111",
  ...values,
});

/** Modelo de vetores do catálogo de mentira: 1 milionésimo de dólar por token. */
export const fakeEmbeddingRow = (values: Partial<AiModelRow> = {}): AiModelRow =>
  fakeModel({
    modelId: "vetores-de-teste",
    label: "Vetores de teste",
    kind: "embedding",
    capabilities: [],
    maxOutputTokens: 0,
    dimensions: 4,
    outputUsdPerMtok: "0.000000",
    ...values,
  });

export type FakeEmbeddingScript = {
  /** Tokens que cada chamada informa. `null`: o provedor não informa (como o Google). */
  usage?: number | null;
  /** Custo informado por chamada, em milionésimos de dólar. */
  reportedCost?: number;
  /** Os vetores de uma chamada; o padrão tem o tamanho pedido ao provedor. */
  vectors?: (values: string[], dimensions: number) => number[][];
  /** Erro da chamada de número `call` (a primeira é 1); `undefined` responde. */
  throws?: (call: number) => unknown;
  delayMs?: number;
  /** Roda antes de a chamada responder: o que acontece "no meio" sem depender de tempo. */
  onCall?: (values: string[]) => unknown;
};

export type FakeEmbeddingCall = {
  values: string[];
  apiKey: string;
  modelId: string;
  dimensions: number | undefined;
  providerOptions: unknown;
};

/** `fakeProvider` com modelo de vetores: registra cada chamada e o pico de chamadas simultâneas. */
export function fakeEmbeddingProvider(script: FakeEmbeddingScript = {}, id = "fake") {
  const calls: FakeEmbeddingCall[] = [];
  const state = { running: 0, peak: 0 };
  const provider = fakeProvider([], { id });

  const createEmbeddingModel: NonNullable<AiProviderModule["createEmbeddingModel"]> = ({
    apiKey,
    modelId,
    dimensions,
  }) =>
    new MockEmbeddingModelV4({
      provider: id,
      modelId,
      maxEmbeddingsPerCall: 1000,
      supportsParallelCalls: true,
      doEmbed: async (options) => {
        const values = options.values as string[];
        calls.push({
          values,
          apiKey,
          modelId,
          dimensions: options.dimensions,
          providerOptions: options.providerOptions,
        });
        const call = calls.length;
        state.peak = Math.max(state.peak, ++state.running);

        try {
          await new Promise((resolve) => setTimeout(resolve, script.delayMs ?? 1));
          await script.onCall?.(values);
          const failure = script.throws?.(call);
          if (failure) throw failure;

          const usage = script.usage === undefined ? values.length * 10 : script.usage;
          return {
            embeddings:
              script.vectors?.(values, dimensions) ??
              values.map(() => Array.from({ length: dimensions }, () => 0.5)),
            ...(usage !== null && { usage: { tokens: usage } }),
            ...(script.reportedCost !== undefined && {
              providerMetadata: { fake: { cost: script.reportedCost } },
            }),
            warnings: [],
          };
        } finally {
          state.running -= 1;
        }
      },
    });
  provider.embeddingOptions = ({ kind }) => ({ [id]: { kind } });

  return Object.assign(provider, { createEmbeddingModel, embeddingCalls: calls, state });
}
