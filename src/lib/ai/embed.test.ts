import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiError } from "@/lib/ai/errors";
import type { AiKey } from "@/lib/ai/keys";
import { resolveEmbedding, type ResolveDeps } from "@/lib/ai/resolve";
import { createEmbedModel, EMBEDDING_BATCH, type EmbedDeps, type EmbedModelInput } from "@/lib/ai/run";
import {
  fakeEmbeddingProvider,
  type FakeEmbeddingScript,
  fakeEmbeddingRow,
  fakeKey,
  providerError,
} from "@/lib/ai/testing";

const env = vi.hoisted(() => ({
  AI_TURN_TIMEOUT_S: 5,
  AI_TURN_BUDGET_USD: 0.5,
}));
const logError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/env", async (original) => ({ ...(await original<object>()), getEnv: () => env }));
vi.mock("@/api/log", () => ({ logError }));

const TENANT = "11111111-1111-4111-8111-111111111111";
const USER = "22222222-2222-4222-8222-222222222222";
const REF = "fake:vetores-de-teste";

type Close = Parameters<EmbedDeps["closeUsage"]>[2];
type Opened = Parameters<EmbedDeps["openUsage"]>[0];

function setup(
  script: FakeEmbeddingScript = {},
  { key, ...values }: Partial<EmbedDeps> & { key?: AiKey } = {},
) {
  const provider = fakeEmbeddingProvider(script);
  const model = fakeEmbeddingRow();
  const opened: Opened[] = [];
  const saved: Array<Parameters<EmbedDeps["saveUsageProgress"]>[2]> = [];
  const closed: Close[] = [];
  const deps: EmbedDeps = {
    resolveEmbedding: vi.fn(async ({ tenantId }) => ({
      model,
      provider,
      key: key ?? fakeKey("platform", provider.id),
      tenantId,
    })),
    assertDailyBudget: vi.fn(async () => {}),
    dailyBudgetReached: vi.fn(async () => false),
    openUsage: vi.fn(async (input) => {
      opened.push(input);
      return "uso-1";
    }),
    saveUsageProgress: vi.fn(async (_tenant, _id, progress) => {
      saved.push(progress);
    }),
    closeUsage: vi.fn(async (_tenant, _id, close) => {
      closed.push(close);
    }),
    markKeyInvalid: vi.fn(async () => {}),
    ...values,
  };

  return { provider, deps, opened, saved, closed, embed: createEmbedModel(deps) };
}

const input = (values: Partial<EmbedModelInput> = {}): EmbedModelInput => ({
  purpose: "embedding",
  modelRef: REF,
  values: ["um", "dois"],
  kind: "document",
  tenantId: TENANT,
  userId: USER,
  ...values,
});

const many = (count: number) => Array.from({ length: count }, (_, index) => `trecho ${index}`);

async function rejectsWith(promise: Promise<unknown>, code: string) {
  const error = await promise.then(
    () => null,
    (failure: unknown) => failure,
  );
  expect(error).toBeInstanceOf(AiError);
  expect((error as AiError).aiCode).toBe(code);
}

beforeEach(() => logError.mockClear());

describe("embedModel", () => {
  it("devolve um vetor por texto, na ordem, e grava uma linha de uso", async () => {
    const { embed, provider, opened, closed } = setup({
      vectors: (values) => values.map((value) => [Number(value.split(" ")[1]) + 1, 0, 0, 0]),
    });

    const result = await embed(input({ values: many(3) }));

    expect(result.vectors.map(([first]) => first)).toEqual([1, 2, 3]);
    expect(result.tokens).toBe(30);
    expect(result.costMicroUsd).toBe(30n);
    expect(provider.embeddingCalls[0]).toMatchObject({
      dimensions: 4,
      providerOptions: { fake: { kind: "document" } },
      apiKey: "chave-secreta-de-teste",
    });
    expect(opened).toEqual([
      expect.objectContaining({
        purpose: "embedding",
        surface: "job",
        tenantId: TENANT,
        actor: { userId: USER },
        keyOrigin: "platform",
      }),
    ]);
    expect(closed).toEqual([
      expect.objectContaining({ outcome: "ok", errorCode: null }),
    ]);
    expect(closed[0]?.totals).toMatchObject({
      costMicroUsd: 30n,
      costSource: "estimated",
      tokens: expect.objectContaining({ input: 30, output: 0 }),
    });
  });

  it("sem pessoa (job) a linha de uso fica sem autor, e a pergunta roda na superfície do app", async () => {
    const { embed, opened } = setup();

    await embed(input({ userId: null, kind: "query" }));

    expect(opened[0]).toMatchObject({ actor: { userId: null }, surface: "app" });
  });

  it("uso não informado vira estimativa pelo tamanho, nunca NaN", async () => {
    const { embed, closed } = setup({ usage: null });

    const result = await embed(input({ values: ["x".repeat(700)] }));

    // 700 bytes a 3,5 por token.
    expect(result.tokens).toBe(200);
    expect(result.costMicroUsd).toBe(200n);
    expect(closed[0]?.totals).toMatchObject({ costSource: "estimated" });
    expect(Number.isFinite(closed[0]?.totals.tokens.input)).toBe(true);
  });

  it("o custo informado pelo provedor vale mais que o do catálogo", async () => {
    const { embed, closed } = setup({ reportedCost: 7 });

    const result = await embed(input());

    expect(result.costMicroUsd).toBe(7n);
    expect(closed[0]?.totals.costSource).toBe("provider");
  });

  it("lotes de 64, no máximo 2 chamadas ao mesmo tempo", async () => {
    const { embed, provider } = setup({ delayMs: 5 });
    const values = many(EMBEDDING_BATCH * 4 + 3);

    const result = await embed(input({ values }));

    expect(EMBEDDING_BATCH).toBe(64);
    expect(provider.embeddingCalls.map((call) => call.values.length)).toEqual([64, 64, 64, 64, 3]);
    expect(provider.state.peak).toBe(2);
    expect(result.vectors).toHaveLength(values.length);
  });

  it("lista vazia não chama ninguém nem abre uso", async () => {
    const { embed, provider, opened } = setup();

    expect(await embed(input({ values: [] }))).toEqual({ vectors: [], tokens: 0, costMicroUsd: 0n });
    expect(provider.embeddingCalls).toEqual([]);
    expect(opened).toEqual([]);
  });

  it.each([
    ["todo zero", () => [[0, 0, 0, 0]]],
    ["com número não finito", () => [[1, Number.NaN, 0, 0]]],
    ["infinito", () => [[1, Number.POSITIVE_INFINITY, 0, 0]]],
    ["de outro tamanho", () => [[1, 2, 3]]],
  ])("recusa vetor %s, e o custo da chamada fica registrado", async (_name, vectors) => {
    const { embed, closed } = setup({ vectors });

    await rejectsWith(embed(input({ values: ["um"] })), "AI_ERROR");

    expect(closed).toEqual([expect.objectContaining({ outcome: "error", errorCode: "AI_ERROR" })]);
    expect(closed[0]?.totals.costMicroUsd).toBe(10n);
  });

  it("teto do dia atingido: nenhuma chamada", async () => {
    const { embed, provider, opened } = setup(
      {},
      {
        assertDailyBudget: async () => {
          throw new AiError("AI_BUDGET_REACHED");
        },
      },
    );

    await rejectsWith(embed(input()), "AI_BUDGET_REACHED");
    expect(provider.embeddingCalls).toEqual([]);
    expect(opened).toEqual([]);
  });

  it("teto atingido no meio: para antes do próximo lote", async () => {
    const reached = vi.fn(async () => true);
    const { embed, provider, closed } = setup({}, { dailyBudgetReached: reached });

    await rejectsWith(embed(input({ values: many(EMBEDDING_BATCH * 5) })), "AI_BUDGET_REACHED");

    expect(provider.embeddingCalls).toHaveLength(2);
    expect(reached).toHaveBeenCalledWith(TENANT, { fresh: true });
    expect(closed[0]).toMatchObject({ outcome: "error", errorCode: "AI_BUDGET_REACHED" });
  });

  it("com a chave da organização não há teto da plataforma", async () => {
    const { embed, deps } = setup({}, { key: fakeKey("tenant") });

    await embed(input({ values: many(EMBEDDING_BATCH * 3) }));

    expect(deps.assertDailyBudget).not.toHaveBeenCalled();
    expect(deps.dailyBudgetReached).not.toHaveBeenCalled();
  });

  it("falha do provedor vira AiError, sem o texto dele no log", async () => {
    const { embed, closed } = setup({
      throws: () => providerError(503, '{"error":"SEGREDO-DO-CORPO"}', "SEGREDO-DA-MENSAGEM"),
    });

    await rejectsWith(embed(input()), "AI_PROVIDER_UNAVAILABLE");

    expect(closed[0]).toMatchObject({ outcome: "error", errorCode: "AI_PROVIDER_UNAVAILABLE" });
    expect(JSON.stringify(logError.mock.calls, (_key, value) => (value instanceof Error ? value.message : value)))
      .not.toContain("SEGREDO");
  });

  it("um lote que falha não apaga o custo dos que já rodaram", async () => {
    const { embed, closed } = setup({ throws: (call) => (call === 2 ? providerError(500) : undefined) });

    await rejectsWith(embed(input({ values: many(EMBEDDING_BATCH * 2) })), "AI_PROVIDER_UNAVAILABLE");

    expect(closed[0]?.totals.costMicroUsd).toBe(BigInt(EMBEDDING_BATCH * 10));
  });
});

describe("resolveEmbedding", () => {
  const provider = fakeEmbeddingProvider();
  const resolve = (values: Partial<ResolveDeps> = {}, ref = REF) =>
    resolveEmbedding(
      { tenantId: TENANT, modelRef: ref },
      {
        catalog: async () => [fakeEmbeddingRow()],
        provider: () => provider,
        preferences: async () => ({ defaultModelId: null, portalModelId: null, allowModelChoice: true }),
        tenantKey: async () => ({ status: "absent" }),
        platformKey: () => fakeKey(),
        ...values,
      },
    );

  it("acha o modelo pela referência", async () => {
    expect((await resolve()).model.modelId).toBe("vetores-de-teste");
  });

  it.each([
    ["que não existe", {}, "fake:outro"],
    ["desligado", { catalog: async () => [fakeEmbeddingRow({ enabled: false })] }, REF],
    ["de conversa", { catalog: async () => [fakeEmbeddingRow({ kind: "chat" })] }, REF],
    ["de provedor desligado", { provider: () => null }, REF],
    ["de provedor sem vetores", { provider: () => ({ ...provider, createEmbeddingModel: undefined }) }, REF],
    ["sem preço, com a chave da plataforma", { catalog: async () => [fakeEmbeddingRow({ inputUsdPerMtok: null })] }, REF],
  ])("recusa modelo %s", async (_name, values, ref) => {
    await rejectsWith(resolve(values as Partial<ResolveDeps>, ref), "AI_NO_MODEL");
  });

  it("chave própria recusada não cai para a da plataforma", async () => {
    await rejectsWith(resolve({ tenantKey: async () => ({ status: "invalid" }) }), "AI_KEY_INVALID");
  });
});
