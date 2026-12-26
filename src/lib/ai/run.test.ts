import { jsonSchema, tool } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiError } from "@/lib/ai/errors";
import {
  createStreamModel,
  generateModel,
  type ModelStream,
  type RunDeps,
  type StreamModelInput,
  type StreamPart,
} from "@/lib/ai/run";
import {
  fakeKey,
  fakeModel,
  fakeProvider,
  fakeResolved,
  type FakeProvider,
  type FakeTurn,
  providerError,
} from "@/lib/ai/testing";

const env = vi.hoisted(() => ({
  AI_TURN_TIMEOUT_S: 5,
  AI_TURN_BUDGET_USD: 0.5,
  AI_MAX_STEPS: 8,
  AI_MAX_OUTPUT_TOKENS: 4096,
}));
const logError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/env", async (original) => ({ ...(await original<object>()), getEnv: () => env }));
vi.mock("@/api/log", () => ({ logError }));

const USER = "22222222-2222-4222-8222-222222222222";

type Close = Parameters<RunDeps["closeUsage"]>[2];
type Opened = Parameters<RunDeps["openUsage"]>[0];

function setup(values: Partial<RunDeps> = {}) {
  const opened: Opened[] = [];
  const saved: Array<Parameters<RunDeps["saveUsageProgress"]>[2]> = [];
  const closed: Close[] = [];
  const deps: RunDeps = {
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
    resolveFallback: vi.fn(async () => null),
    markKeyInvalid: vi.fn(async () => {}),
    ...values,
  };

  return { deps, opened, saved, closed, stream: createStreamModel(deps) };
}

function inputFor(
  provider: FakeProvider,
  values: Partial<StreamModelInput> = {},
): StreamModelInput {
  return {
    purpose: "chat",
    actor: { userId: USER },
    resolved: fakeResolved(provider),
    instructions: "INSTRUCOES-DO-SISTEMA",
    messages: [{ role: "user", content: "olá" }],
    abortSignal: new AbortController().signal,
    ...values,
  };
}

const executed = vi.fn(async () => "feito");
const tools = {
  listar: tool({
    inputSchema: jsonSchema<object>({ type: "object", properties: {} }),
    execute: executed,
  }),
};

async function collect({ stream }: ModelStream) {
  const parts: StreamPart[] = [];
  for await (const part of stream) parts.push(part);
  return parts;
}

const textOf = (parts: StreamPart[]) =>
  parts.map((part) => (part.type === "text-delta" ? part.text : "")).join("");

const errorCodeOf = (parts: StreamPart[]) => {
  const part = parts.find(({ type }) => type === "error");
  if (part?.type !== "error") return null;
  expect(part.error).toBeInstanceOf(AiError);
  return (part.error as AiError).aiCode;
};

const consoleMethods = ["log", "info", "warn", "error", "debug"] as const;
const consoleSpies = consoleMethods.map((name) => vi.spyOn(console, name));

beforeEach(() => {
  Object.assign(env, {
    AI_TURN_TIMEOUT_S: 5,
    AI_TURN_BUDGET_USD: 0.5,
    AI_MAX_STEPS: 8,
    AI_MAX_OUTPUT_TOKENS: 4096,
  });
  vi.clearAllMocks();
});

afterEach(() => {
  // Nenhum teste deste arquivo, nem os de erro, pode escrever no console.
  for (const spy of consoleSpies) expect(spy).not.toHaveBeenCalled();
  // O que vai ao log nunca traz a conversa, as instruções nem a chave.
  const logged = logError.mock.calls
    .flatMap(([context, error]) => [context, String(error), JSON.stringify(error)])
    .join();
  expect(logged).not.toMatch(/SECRETA|INSTRUCOES|chave-secreta/);
});

describe("turno que dá certo", () => {
  it("abre o uso antes de chamar o provedor e o fecha com a medida", async () => {
    const provider = fakeProvider([{ text: "Oi, tudo bem", usage: { input: 100, output: 10 } }]);
    const { stream, opened, closed, deps } = setup({
      openUsage: vi.fn(async () => {
        expect(provider.calls).toHaveLength(0);
        return "uso-1";
      }),
    });
    const run = await stream(inputFor(provider, { threadId: "t-1", runId: "r-1" }));
    const parts = await collect(run);

    expect(textOf(parts)).toBe("Oi, tudo bem");
    expect(parts.at(-1)?.type).toBe("finish");
    expect(opened).toEqual([]);
    expect(deps.openUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "message",
        surface: "app",
        keyOrigin: "platform",
        threadId: "t-1",
        runId: "r-1",
        actor: { userId: USER },
      }),
    );
    // 100 × 1 + 10 × 10
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({
      outcome: "ok",
      errorCode: null,
      totals: { costMicroUsd: 200n, costSource: "estimated", steps: 1, toolCalls: 0 },
    });
    expect(closed[0]?.firstTokenMs).toBeGreaterThanOrEqual(0);
    expect(await run.done).toMatchObject({ outcome: "ok", model: { fallback: false } });
  });

  it("o custo informado pelo provedor vale mais que a estimativa", async () => {
    const { stream, closed } = setup();
    await collect(await stream(inputFor(fakeProvider([{ text: "oi", reportedCost: 7 }]))));

    expect(closed[0]?.totals).toMatchObject({ costMicroUsd: 7n, costSource: "provider" });
  });

  it("instruções, saída máxima e chave vão explícitas; sem telemetria nem repetição do SDK", async () => {
    const provider = fakeProvider([{ text: "oi" }], {
      cacheMark: { fake: { cacheControl: { type: "ephemeral" } } },
    });
    const { stream } = setup();
    const model = fakeModel({ maxOutputTokens: 500, capabilities: ["prompt_cache"] });
    await collect(await stream(inputFor(provider, { resolved: fakeResolved(provider, { model }) })));

    const [call] = provider.calls;
    expect(call?.apiKey).toBe("chave-secreta-de-teste");
    expect(call?.options.maxOutputTokens).toBe(500);
    expect(call?.options.prompt[0]).toMatchObject({
      role: "system",
      content: "INSTRUCOES-DO-SISTEMA",
      providerOptions: { fake: { cacheControl: { type: "ephemeral" } } },
    });
  });

  it("modelo sem a capacidade de ferramentas roda sem elas", async () => {
    const provider = fakeProvider([{ text: "oi" }]);
    const model = fakeModel({ capabilities: [] });
    const { stream } = setup();
    await collect(
      await stream(inputFor(provider, { tools, resolved: fakeResolved(provider, { model }) })),
    );

    expect(provider.calls[0]?.options.tools ?? []).toEqual([]);
  });

  it("generateModel usa o mesmo caminho e devolve só o texto do último passo", async () => {
    const provider = fakeProvider([
      { text: "vou ver", tools: [{ name: "listar" }] },
      { text: "pronto" },
    ]);
    const { stream, closed } = setup();

    expect(await generateModel(inputFor(provider, { tools }), stream)).toMatchObject({
      text: "pronto",
      outcome: "ok",
      usageId: "uso-1",
    });
    expect(closed).toHaveLength(1);

    const failing = fakeProvider([{ text: "a", errorAfter: providerError(500) }]);
    await expect(generateModel(inputFor(failing), stream)).rejects.toMatchObject({
      code: "AI_PROVIDER_UNAVAILABLE",
    });
  });
});

describe("falha antes do primeiro pedaço", () => {
  const down: FakeTurn = { throws: providerError(503) };
  const withFallback = (spare: FakeProvider) =>
    setup({
      resolveFallback: vi.fn(async () =>
        fakeResolved(spare, { model: fakeModel({ provider: spare.id, modelId: "reserva" }) }),
      ),
    });

  it("repete o mesmo modelo uma vez, sem a pessoa ver", async () => {
    const provider = fakeProvider([down, { text: "voltou" }]);
    const { stream, closed, deps } = setup();

    expect(textOf(await collect(await stream(inputFor(provider))))).toBe("voltou");
    expect(provider.calls).toHaveLength(2);
    expect(deps.openUsage).toHaveBeenCalledTimes(1);
    expect(closed).toHaveLength(1);
    // A tentativa que falhou não soma passo nem custo.
    expect(closed[0]?.totals.steps).toBe(1);
  });

  it("persistindo, troca para o reserva e grava o modelo que rodou", async () => {
    const main = fakeProvider([down, down]);
    const spare = fakeProvider([{ text: "sou o reserva" }], { id: "outro" });
    const { stream, closed } = withFallback(spare);
    const run = await stream(inputFor(main));

    expect(run.model).toMatchObject({ provider: "outro", modelId: "reserva", fallback: true });
    expect(textOf(await collect(run))).toBe("sou o reserva");
    expect([main.calls.length, spare.calls.length]).toEqual([2, 1]);
    expect(closed[0]).toMatchObject({ provider: "outro", modelId: "reserva", outcome: "ok" });
  });

  it("esgotou: três chamadas no máximo e erro estável, com o uso fechado", async () => {
    const main = fakeProvider([down, down]);
    const spare = fakeProvider([down], { id: "outro" });
    const { stream, closed } = withFallback(spare);

    await expect(stream(inputFor(main))).rejects.toMatchObject({
      code: "AI_PROVIDER_UNAVAILABLE",
      status: 502,
      beforeFirstChunk: true,
    });
    expect([main.calls.length, spare.calls.length]).toEqual([2, 1]);
    expect(closed).toMatchObject([
      {
        outcome: "error",
        errorCode: "AI_PROVIDER_UNAVAILABLE",
        totals: { costMicroUsd: 0n, steps: 0 },
      },
    ]);
  });

  it.each([400, 401, 402, 403])("HTTP %i não repete nem troca de modelo", async (status) => {
    const provider = fakeProvider([{ throws: providerError(status) }]);
    const { stream, deps, closed } = setup();

    await expect(stream(inputFor(provider))).rejects.toBeInstanceOf(AiError);
    expect(provider.calls).toHaveLength(1);
    expect(deps.resolveFallback).not.toHaveBeenCalled();
    expect(closed).toHaveLength(1);
  });

  it("o erro que chega dentro da resposta 200 também é visto antes de devolver o stream", async () => {
    const provider = fakeProvider([
      { errorAfter: { type: "overloaded_error", message: "x" } },
      { text: "ok" },
    ]);
    const { stream } = setup();

    expect(textOf(await collect(await stream(inputFor(provider))))).toBe("ok");
    expect(provider.calls).toHaveLength(2);
  });

  it("chave recusada só vale se o teste da chave também recusar", async () => {
    const { stream, deps } = setup();
    const run = (
      keyCheck: "ok" | "invalid" | "unavailable",
      origin: "platform" | "tenant",
      status = 401,
    ) => {
      const provider = fakeProvider([{ throws: providerError(status) }], { keyCheck });
      return stream(
        inputFor(provider, { resolved: fakeResolved(provider, { key: fakeKey(origin) }) }),
      );
    };

    await expect(run("invalid", "platform")).rejects.toMatchObject({ code: "AI_NO_KEY" });
    await expect(run("ok", "tenant")).rejects.toMatchObject({ code: "AI_ERROR" });
    await expect(run("unavailable", "tenant")).rejects.toMatchObject({ code: "AI_ERROR" });
    // 403 pode ser conteúdo, permissão ou região: nem o teste da chave roda.
    await expect(run("invalid", "tenant", 403)).rejects.toMatchObject({ code: "AI_ERROR" });
    expect(deps.markKeyInvalid).not.toHaveBeenCalled();

    await expect(run("invalid", "tenant")).rejects.toMatchObject({ code: "AI_KEY_INVALID" });
    expect(deps.markKeyInvalid).toHaveBeenCalledTimes(1);
    expect(deps.markKeyInvalid).toHaveBeenCalledWith(expect.objectContaining({ origin: "tenant" }));
  });

  it("falha ao marcar a chave não muda o erro da pessoa", async () => {
    const provider = fakeProvider([{ throws: providerError(401) }], { keyCheck: "invalid" });
    const { stream } = setup({
      markKeyInvalid: vi.fn(async () => {
        throw new Error("banco fora");
      }),
    });

    await expect(
      stream(inputFor(provider, { resolved: fakeResolved(provider, { key: fakeKey("tenant") }) })),
    ).rejects.toMatchObject({ code: "AI_KEY_INVALID" });
  });

  it("sem conseguir abrir a linha de uso, o provedor nunca é chamado", async () => {
    const provider = fakeProvider([{ text: "oi" }]);
    const { stream } = setup({
      openUsage: vi.fn(async () => {
        throw new Error("banco fora");
      }),
    });

    await expect(stream(inputFor(provider))).rejects.toMatchObject({ code: "AI_ERROR" });
    expect(provider.calls).toHaveLength(0);
  });

  it("teto do dia atingido: nem abre o uso; com a chave da organização, nem confere", async () => {
    const reached = {
      assertDailyBudget: vi.fn(async () => {
        throw new AiError("AI_BUDGET_REACHED");
      }),
    };
    const provider = fakeProvider([{ text: "oi" }]);
    const { stream, deps } = setup(reached);

    await expect(stream(inputFor(provider))).rejects.toMatchObject({
      code: "AI_BUDGET_REACHED",
      status: 429,
    });
    expect(deps.openUsage).not.toHaveBeenCalled();
    expect(provider.calls).toHaveLength(0);

    await collect(
      await stream(
        inputFor(provider, { resolved: fakeResolved(provider, { key: fakeKey("tenant") }) }),
      ),
    );
    expect(deps.assertDailyBudget).toHaveBeenCalledTimes(1);
  });
});

describe("falha depois do primeiro pedaço", () => {
  it("não repete, traduz o erro e estima o custo do passo cortado", async () => {
    const provider = fakeProvider([{ text: "começo ", errorAfter: providerError(503) }]);
    const { stream, closed, deps } = setup();
    const parts = await collect(await stream(inputFor(provider)));

    expect(textOf(parts)).toBe("começo ");
    expect(errorCodeOf(parts)).toBe("AI_PROVIDER_UNAVAILABLE");
    expect(JSON.stringify(parts)).not.toContain("SECRETA");
    expect(provider.calls).toHaveLength(1);
    expect(deps.resolveFallback).not.toHaveBeenCalled();
    expect(closed[0]).toMatchObject({
      outcome: "error",
      errorCode: "AI_PROVIDER_UNAVAILABLE",
      totals: { costSource: "estimated", steps: 1 },
    });
    expect(closed[0]?.totals.costMicroUsd).toBeGreaterThan(0n);
  });

  it("filtro de conteúdo vira recusa", async () => {
    const { stream, closed } = setup();
    const parts = await collect(
      await stream(inputFor(fakeProvider([{ text: "hum", finish: "content-filter" }]))),
    );

    expect(errorCodeOf(parts)).toBe("AI_REFUSED");
    expect(closed[0]).toMatchObject({ outcome: "error", errorCode: "AI_REFUSED" });
  });

  it("saída toda gasta em raciocínio é erro visível, e não mensagem em branco", async () => {
    const { stream } = setup();
    const parts = await collect(
      await stream(inputFor(fakeProvider([{ reasoning: "penso", finish: "length" }]))),
    );

    expect(errorCodeOf(parts)).toBe("AI_ERROR");
  });

  it("falha ao fechar o uso não muda a resposta", async () => {
    const { stream } = setup({
      closeUsage: vi.fn(async () => {
        throw new Error("banco fora");
      }),
    });
    const run = await stream(inputFor(fakeProvider([{ text: "oi" }])));

    expect((await collect(run)).at(-1)?.type).toBe("finish");
    expect((await run.done).outcome).toBe("ok");
    expect(logError).toHaveBeenCalledWith("Falha ao fechar o uso de IA", expect.any(Error));
  });
});

describe("passos e ferramentas", () => {
  const loop = (count: number): FakeTurn[] =>
    Array.from({ length: count }, () => ({
      tools: [{ name: "listar" }],
      usage: { input: 100, output: 10 },
    }));

  it("sem parada de quem chama, o laço vai até AI_MAX_STEPS", async () => {
    env.AI_MAX_STEPS = 3;
    const provider = fakeProvider(loop(10));
    const { stream, closed, saved } = setup();
    await collect(await stream(inputFor(provider, { tools })));

    expect(provider.calls).toHaveLength(3);
    expect(saved.map(({ totals }) => totals.costMicroUsd)).toEqual([200n, 400n, 600n]);
    expect(closed[0]).toMatchObject({ outcome: "ok", totals: { steps: 3, toolCalls: 3 } });
  });

  it("a parada de quem chama vale", async () => {
    const provider = fakeProvider(loop(10));
    const { stream } = setup();
    await collect(
      await stream(inputFor(provider, { tools, stopWhen: [({ steps }) => steps.length === 2] })),
    );

    expect(provider.calls).toHaveLength(2);
  });

  it("onStepEnd é aguardado; se falhar, o turno para", async () => {
    const provider = fakeProvider(loop(10));
    const { stream, closed } = setup();
    let calls = 0;
    const parts = await collect(
      await stream(
        inputFor(provider, {
          tools,
          onStepEnd: async () => {
            calls += 1;
            if (calls === 2) throw new Error("não gravou");
          },
        }),
      ),
    );

    expect(errorCodeOf(parts)).toBe("AI_ERROR");
    expect(closed[0]).toMatchObject({ outcome: "error", errorCode: "AI_ERROR" });
    expect(provider.calls.length).toBeLessThanOrEqual(3);
  });

  it("teto por turno: para antes do próximo passo e guarda o que já saiu", async () => {
    // 200 milionésimos por passo: o terceiro alcança o teto de 500.
    env.AI_TURN_BUDGET_USD = 0.0005;
    const provider = fakeProvider(loop(10));
    const { stream, closed } = setup();
    const parts = await collect(await stream(inputFor(provider, { tools })));

    expect(provider.calls).toHaveLength(3);
    expect(errorCodeOf(parts)).toBe("AI_BUDGET_REACHED");
    expect(parts.filter(({ type }) => type === "tool-result")).toHaveLength(3);
    expect(closed[0]).toMatchObject({
      outcome: "error",
      errorCode: "AI_BUDGET_REACHED",
      totals: { costMicroUsd: 600n },
    });
  });

  it("teto do dia conferido de novo a cada passo, sem cache", async () => {
    const provider = fakeProvider(loop(10));
    let checks = 0;
    const { stream, deps } = setup({ dailyBudgetReached: vi.fn(async () => ++checks === 2) });
    const parts = await collect(await stream(inputFor(provider, { tools })));

    expect(errorCodeOf(parts)).toBe("AI_BUDGET_REACHED");
    expect(provider.calls).toHaveLength(2);
    expect(deps.dailyBudgetReached).toHaveBeenCalledWith(expect.any(String), { fresh: true });
  });

  it.each([
    ["conferir o orçamento", { dailyBudgetReached: async () => Promise.reject(new Error("x")) }],
    ["gravar o passo", { saveUsageProgress: async () => Promise.reject(new Error("x")) }],
  ])("não conseguiu %s: para (falha fechada)", async (_what, broken) => {
    const provider = fakeProvider(loop(10));
    const { stream } = setup(broken);
    const parts = await collect(await stream(inputFor(provider, { tools })));

    expect(errorCodeOf(parts)).toBe("AI_ERROR");
    expect(provider.calls).toHaveLength(1);
  });

  it("com a chave da organização não há teto em dinheiro", async () => {
    env.AI_TURN_BUDGET_USD = 0.0001;
    env.AI_MAX_STEPS = 3;
    const provider = fakeProvider(loop(10));
    const { stream, deps, closed } = setup();
    const resolved = fakeResolved(provider, {
      key: fakeKey("tenant"),
      model: fakeModel({ inputUsdPerMtok: null }),
    });
    await collect(await stream(inputFor(provider, { tools, resolved })));

    expect(provider.calls).toHaveLength(3);
    expect(deps.dailyBudgetReached).not.toHaveBeenCalled();
    expect(closed[0]).toMatchObject({ outcome: "ok", totals: { costMicroUsd: null } });
  });

  it("provedor que não informa o uso é medido por estimativa", async () => {
    const { stream, closed } = setup();
    await collect(await stream(inputFor(fakeProvider([{ text: "resposta", usage: null }]))));

    expect(closed[0]?.totals.tokens.input).toBeGreaterThan(0);
    expect(closed[0]?.totals.costMicroUsd).toBeGreaterThan(0n);
  });
});

describe("parada e tempo limite", () => {
  it("parada da pessoa no meio: aborta o provedor, conta o custo e não é erro", async () => {
    const provider = fakeProvider([{ text: "um dois", hang: true }]);
    const { stream, closed } = setup();
    const controller = new AbortController();
    const run = await stream(inputFor(provider, { abortSignal: controller.signal }));
    setTimeout(() => controller.abort(), 20);
    const parts = await collect(run);

    expect(textOf(parts)).toBe("um dois");
    expect(parts.at(-1)?.type).toBe("abort");
    expect(provider.calls[0]?.options.abortSignal?.aborted).toBe(true);
    expect(closed).toHaveLength(1);
    expect(closed[0]).toMatchObject({ outcome: "stopped", errorCode: null });
    expect(closed[0]?.totals.costMicroUsd).toBeGreaterThan(0n);
  });

  it("parada antes do primeiro pedaço devolve um stream só com `abort`", async () => {
    const provider = fakeProvider([{ silent: true }]);
    const { stream, closed } = setup();
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const run = await stream(inputFor(provider, { abortSignal: controller.signal }));

    expect((await collect(run)).map(({ type }) => type)).toEqual(["abort"]);
    expect(closed[0]).toMatchObject({ outcome: "stopped" });
    expect(closed[0]?.totals.costMicroUsd).toBeGreaterThan(0n);
  });

  it("sinal já abortado: o provedor não é chamado", async () => {
    const provider = fakeProvider([{ text: "oi" }]);
    const { stream, closed } = setup();
    await collect(await stream(inputFor(provider, { abortSignal: AbortSignal.abort() })));

    expect(provider.calls).toHaveLength(0);
    expect(closed[0]).toMatchObject({ outcome: "stopped", totals: { costMicroUsd: 0n } });
  });

  it("tempo limite antes do primeiro pedaço vira HTTP 504 e não repete", async () => {
    env.AI_TURN_TIMEOUT_S = 0.03;
    const provider = fakeProvider([{ silent: true }, { text: "tarde" }]);
    const { stream, closed } = setup();

    await expect(stream(inputFor(provider))).rejects.toMatchObject({
      code: "AI_TIMEOUT",
      status: 504,
    });
    expect(provider.calls).toHaveLength(1);
    expect(closed[0]).toMatchObject({ outcome: "timeout", errorCode: "AI_TIMEOUT" });
  });

  it("tempo limite no meio fecha o uso mesmo que ninguém esteja lendo", async () => {
    env.AI_TURN_TIMEOUT_S = 0.05;
    const { stream, closed } = setup();
    const run = await stream(inputFor(fakeProvider([{ text: "oi", hang: true }])));

    expect(await run.done).toMatchObject({ outcome: "timeout", errorCode: "AI_TIMEOUT" });
    expect(closed).toHaveLength(1);
    expect(errorCodeOf(await collect(run))).toBe("AI_TIMEOUT");
  });

  it("quem lê desistiu: conta como parada", async () => {
    const provider = fakeProvider([{ text: "oi", hang: true }]);
    const { stream, closed } = setup();
    const run = await stream(inputFor(provider));
    await run.stream.cancel();

    expect((await run.done).outcome).toBe("stopped");
    expect(provider.calls[0]?.options.abortSignal?.aborted).toBe(true);
    expect(closed).toHaveLength(1);
  });
});

describe("continuação com resposta vazia", () => {
  it("repete uma vez com `confirmei`, no mesmo turno e na mesma linha de uso", async () => {
    const provider = fakeProvider([
      { reasoning: "hum", usage: { input: 100, output: 10 } },
      { text: "feito", usage: { input: 100, output: 10 } },
    ]);
    const { stream, closed, deps } = setup();
    const parts = await collect(await stream(inputFor(provider, { kind: "continue" })));

    expect(textOf(parts)).toBe("feito");
    expect(parts.filter(({ type }) => type === "start")).toHaveLength(1);
    expect(parts.filter(({ type }) => type === "finish")).toHaveLength(1);
    expect(provider.calls[1]?.options.prompt.at(-1)).toMatchObject({
      role: "user",
      content: [{ type: "text", text: "confirmei" }],
    });
    expect(JSON.stringify(provider.calls[1]?.options.prompt)).not.toContain("hum");
    expect(deps.openUsage).toHaveBeenCalledTimes(1);
    expect(closed).toMatchObject([
      { outcome: "ok", totals: { steps: 2, costMicroUsd: 400n } },
    ]);
  });

  it("a repetição leva o que as ferramentas já responderam e não as roda de novo", async () => {
    const provider = fakeProvider([
      { tools: [{ name: "listar" }] },
      { reasoning: "hum" },
      { text: "feito" },
    ]);
    const { stream } = setup();
    await collect(await stream(inputFor(provider, { kind: "continue", tools })));

    expect(executed).toHaveBeenCalledTimes(1);
    expect(provider.calls[2]?.options.prompt.map(({ role }) => role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "user",
    ]);
  });

  it("não repete duas vezes, nem em mensagem comum, nem com o orçamento gasto", async () => {
    const twice = fakeProvider([{ reasoning: "a" }, { reasoning: "b" }, { text: "c" }]);
    await collect(await setup().stream(inputFor(twice, { kind: "continue" })));
    expect(twice.calls).toHaveLength(2);

    const plain = fakeProvider([{ reasoning: "a" }, { text: "c" }]);
    await collect(await setup().stream(inputFor(plain)));
    expect(plain.calls).toHaveLength(1);

    const broke = fakeProvider([{ reasoning: "a" }, { text: "c" }]);
    const { stream } = setup({ dailyBudgetReached: async () => true });
    const parts = await collect(await stream(inputFor(broke, { kind: "continue" })));
    expect(broke.calls).toHaveLength(1);
    expect(errorCodeOf(parts)).toBe("AI_BUDGET_REACHED");
  });
});

describe("arquivos na entrada", () => {
  const photo = new Uint8Array(600 * 1024).fill(7);
  const withPhoto: StreamModelInput["messages"] = [
    {
      role: "user",
      content: [
        { type: "file", mediaType: "image/png", data: photo },
        { type: "text", text: "veja" },
      ],
    },
  ];

  it("o turno cortado cobra o custo fixo do anexo, não o tamanho do arquivo", async () => {
    const provider = fakeProvider([{ text: "começo", hang: true }]);
    const { stream, closed } = setup();
    const controller = new AbortController();
    const running = await stream(
      inputFor(provider, {
        messages: withPhoto,
        attachments: { tokens: 5_000, requires: ["image"] },
        abortSignal: controller.signal,
      }),
    );
    const reading = collect(running);
    controller.abort();
    await reading;

    const { input } = closed[0]?.totals.tokens ?? { input: 0 };
    expect(input).toBeGreaterThanOrEqual(5_000);
    expect(input).toBeLessThan(6_000);
  });

  it("turno com ferramentas não passa para um reserva que não as chama", async () => {
    const down: FakeTurn = { throws: providerError(503) };
    const main = fakeProvider([down, down]);
    const spare = fakeProvider([{ text: "não devia" }], { id: "reserva" });
    const { stream } = setup({
      resolveFallback: vi.fn(async () =>
        fakeResolved(spare, { model: fakeModel({ provider: spare.id, capabilities: [] }) }),
      ),
    });

    await expect(stream(inputFor(main, { tools }))).rejects.toMatchObject({
      code: "AI_PROVIDER_UNAVAILABLE",
    });
    expect(spare.calls).toHaveLength(0);
  });

  it("o reserva sem a capacidade não recebe o arquivo", async () => {
    const provider = fakeProvider([{ throws: providerError(503) }, { throws: providerError(503) }]);
    const spare = fakeProvider([{ text: "não devia" }], { id: "reserva" });
    const fallback = fakeResolved(spare);
    const { stream } = setup({ resolveFallback: vi.fn(async () => fallback) });

    await expect(
      stream(
        inputFor(provider, {
          messages: withPhoto,
          attachments: { tokens: 5_000, requires: ["image"] },
        }),
      ),
    ).rejects.toBeInstanceOf(AiError);
    expect(spare.calls).toHaveLength(0);
  });
});

describe("ajustes de quem conduz uma execução", () => {
  const listing = { tools: [{ name: "listar" }] };
  const limits = { budgetMicroUsd: 1_000_000n, timeoutS: 5 };

  it("temperatura e saída vão ao pedido; a saída não passa do teto do modelo", async () => {
    const provider = fakeProvider([{ text: "a" }, { text: "b" }]);
    const { stream } = setup();
    await collect(await stream(inputFor(provider, { params: { temperature: 0.3, maxOutputTokens: 50 } })));
    await collect(await stream(inputFor(provider, { params: { maxOutputTokens: 900_000 } })));

    expect(provider.calls[0]?.options).toMatchObject({ temperature: 0.3, maxOutputTokens: 50 });
    expect(provider.calls[1]?.options.maxOutputTokens).toBe(4_096);
    expect(provider.calls[1]?.options.temperature).toBeUndefined();
  });

  it("beforeStep roda antes de cada chamada, e `finalAnswer` proíbe ferramenta naquele passo", async () => {
    const provider = fakeProvider([listing, { text: "fim" }]);
    const { stream } = setup();
    const seen: Array<[number, number]> = [];
    await collect(
      await stream(
        inputFor(provider, {
          tools,
          beforeStep: async ({ number }) => {
            seen.push([number, provider.calls.length]);
            return { finalAnswer: number === 1 };
          },
        }),
      ),
    );

    expect(seen).toEqual([[0, 0], [1, 1]]);
    expect(provider.calls.map(({ options }) => options.toolChoice?.type)).toEqual(["auto", "none"]);
  });

  it("beforeStep que lança, ou que para o sinal, não deixa a chamada sair", async () => {
    const provider = fakeProvider([{ text: "não" }]);
    const { stream } = setup();
    await expect(
      stream(
        inputFor(provider, {
          beforeStep: async () => {
            throw new Error("banco fora");
          },
        }),
      ),
    ).rejects.toMatchObject({ code: "AI_ERROR" });

    const own = new AbortController();
    const run = await stream(
      inputFor(provider, {
        abortSignal: own.signal,
        beforeStep: async () => {
          own.abort();
          return { finalAnswer: false };
        },
      }),
    );
    expect(await run.done).toMatchObject({ outcome: "stopped" });
    expect(provider.calls).toHaveLength(0);
  });

  it("onCallEnd recebe a chamada antes das ferramentas dela, com a soma do turno", async () => {
    const provider = fakeProvider([{ text: "olho", ...listing }, { text: "fim" }]);
    const { stream } = setup();
    const calls: unknown[] = [];
    executed.mockClear();
    await collect(
      await stream(
        inputFor(provider, {
          tools,
          onCallEnd: async ({ text, costMicroUsd, totals }) => {
            calls.push([text, executed.mock.calls.length, costMicroUsd, totals.costMicroUsd]);
          },
        }),
      ),
    );

    expect(calls).toEqual([
      ["olho", 0, 200n, 200n],
      ["fim", 1, 200n, 400n],
    ]);
  });

  it("onCallEnd que lança encerra o turno", async () => {
    const provider = fakeProvider([{ text: "olho", ...listing }, { text: "não" }]);
    const { stream } = setup();
    const run = await stream(
      inputFor(provider, {
        tools,
        onCallEnd: async () => {
          throw new Error("banco fora");
        },
      }),
    );
    await collect(run);

    expect(await run.done).toMatchObject({ outcome: "error", errorCode: "AI_ERROR" });
    expect(provider.calls).toHaveLength(1);
  });

  it("o teto da execução vale no lugar do teto do turno, e só na chave da plataforma", async () => {
    const spend = async (origin: "platform" | "tenant") => {
      const provider = fakeProvider([listing, { text: "fim" }]);
      const { stream } = setup();
      const run = await stream(
        inputFor(provider, {
          tools,
          resolved: fakeResolved(provider, { key: fakeKey(origin) }),
          limits: { ...limits, budgetMicroUsd: 200n },
        }),
      );
      await collect(run);
      return (await run.done).errorCode;
    };

    expect(await spend("platform")).toBe("AI_BUDGET_REACHED");
    expect(await spend("tenant")).toBeNull();
  });

  it("com `limits`, o pedido que não cabe na janela é recusado; sem, segue como antes", async () => {
    const provider = fakeProvider([{ text: "ok" }]);
    const { stream } = setup();
    const messages = [{ role: "user" as const, content: "x".repeat(200_000) }];

    await expect(stream(inputFor(provider, { messages, limits }))).rejects.toMatchObject({
      code: "AI_CONTEXT_TOO_LONG",
    });
    expect(provider.calls).toHaveLength(0);
    await collect(await stream(inputFor(provider, { messages })));
    expect(provider.calls).toHaveLength(1);
  });

  it("ferramentas em fila quando pedido", async () => {
    let running = 0;
    let peak = 0;
    const slow = {
      listar: tool({
        inputSchema: jsonSchema<object>({ type: "object", properties: {} }),
        execute: async () => {
          peak = Math.max(peak, ++running);
          await new Promise((resolve) => setTimeout(resolve, 10));
          running -= 1;
          return "feito";
        },
      }),
    };
    const three = { tools: Array.from({ length: 3 }, () => ({ name: "listar" })) };
    const { stream } = setup();
    await collect(
      await stream(
        inputFor(fakeProvider([three, { text: "fim" }]), { tools: slow, toolCallConcurrency: 1 }),
      ),
    );

    expect(peak).toBe(1);
  });
});
