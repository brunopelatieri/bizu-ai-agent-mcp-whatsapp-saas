import { embedMany, jsonSchema, tool } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStreamModel, type RunDeps } from "@/lib/ai/run";
import { buildRegistry } from "@/lib/ai/registry";
import { fakeKey, fakeModel, providerError } from "@/lib/ai/testing";
import type { AiProviderModule } from "@/lib/ai/types";

/**
 * Prova por provedor, com a rede trocada por uma de mentira: endereço, privacidade e tradução de erro.
 * Percorre as pastas que existem: apagar um módulo não quebra este arquivo.
 */

const env = vi.hoisted(() => ({
  AI_TURN_TIMEOUT_S: 5,
  AI_TURN_BUDGET_USD: 0.5,
  AI_MAX_STEPS: 8,
  AI_MAX_OUTPUT_TOKENS: 4096,
}));
vi.mock("@/lib/env", async (original) => ({ ...(await original<object>()), getEnv: () => env }));
vi.mock("@/api/log", () => ({ logError: vi.fn() }));

const files = import.meta.glob<{ default: AiProviderModule }>("./providers/*/index.ts", {
  eager: true,
});
const modules = Object.entries(files).map(([file, { default: module }]) => ({
  folder: file.split("/").at(-2) ?? "",
  module,
}));

type Expected = {
  base: string;
  keyHeader: string;
  probe: string;
  /** O corpo de um pedido com raciocínio e ferramentas. */
  body: object;
  /** O mesmo trecho do corpo, com o raciocínio alto e desligado. */
  effort: { high: object; off: object };
  /** Status e corpo de uma chave recusada por este provedor. */
  refused: [number, string];
  /** Só em quem tem vetores: para onde o pedido vai, o que leva e o que o provedor responde. */
  vectors?: { url: string; body: object; answer: object; tokens: number };
};

const VECTOR = [0.1, 0.2];

const EXPECTED: Record<string, Expected> = {
  openrouter: {
    base: "https://openrouter.ai/api/v1/",
    keyHeader: "authorization",
    probe: "https://openrouter.ai/api/v1/key",
    body: {
      provider: { data_collection: "deny", require_parameters: true },
      plugins: [{ id: "context-compression", enabled: false }],
      reasoning: { effort: "low" },
      user: expect.stringMatching(/^[0-9a-f]{32}$/),
    },
    effort: { high: { reasoning: { effort: "high" } }, off: { reasoning: { effort: "none" } } },
    refused: [401, '{"error":{"message":"User not found.","code":401}}'],
    vectors: {
      url: "https://openrouter.ai/api/v1/embeddings",
      // O OpenRouter ignora a opção da chamada: a dimensão só sai pelo corpo (KB0).
      body: { model: "modelo/x", input: ["a", "b"], dimensions: 1536, provider: { data_collection: "deny" } },
      answer: {
        object: "list",
        model: "modelo/x",
        data: [
          { object: "embedding", index: 0, embedding: VECTOR },
          { object: "embedding", index: 1, embedding: VECTOR },
        ],
        usage: { prompt_tokens: 4, total_tokens: 4 },
      },
      tokens: 4,
    },
  },
  anthropic: {
    base: "https://api.anthropic.com/v1/",
    keyHeader: "x-api-key",
    probe: "https://api.anthropic.com/v1/models?limit=1",
    body: { thinking: { type: "adaptive" }, output_config: { effort: "low" } },
    effort: {
      high: { thinking: { type: "adaptive" }, output_config: { effort: "high" } },
      off: { thinking: { type: "disabled" } },
    },
    refused: [401, '{"type":"error","error":{"type":"authentication_error","message":"x"}}'],
  },
  openai: {
    base: "https://api.openai.com/v1/",
    keyHeader: "authorization",
    probe: "https://api.openai.com/v1/models",
    body: { store: false, reasoning: { effort: "low" } },
    effort: { high: { reasoning: { effort: "high" } }, off: { reasoning: { effort: "none" } } },
    refused: [401, '{"error":{"message":"Incorrect API key","code":"invalid_api_key"}}'],
    vectors: {
      url: "https://api.openai.com/v1/embeddings",
      body: { model: "modelo/x", input: ["a", "b"], dimensions: 1536 },
      answer: {
        object: "list",
        model: "modelo/x",
        data: [
          { object: "embedding", index: 0, embedding: VECTOR },
          { object: "embedding", index: 1, embedding: VECTOR },
        ],
        usage: { prompt_tokens: 4, total_tokens: 4 },
      },
      tokens: 4,
    },
  },
  xai: {
    base: "https://api.x.ai/v1/",
    keyHeader: "authorization",
    probe: "https://api.x.ai/v1/api-key",
    body: { store: false },
    effort: { high: { reasoning: { effort: "high" } }, off: { reasoning: { effort: "none" } } },
    refused: [400, '{"code":"invalid-argument","error":"Incorrect API key"}'],
  },
  google: {
    base: "https://generativelanguage.googleapis.com/v1beta/",
    keyHeader: "x-goog-api-key",
    probe: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1",
    body: { generationConfig: { thinkingConfig: { thinkingLevel: "low" } } },
    effort: {
      high: { generationConfig: { thinkingConfig: { thinkingLevel: "high" } } },
      off: { generationConfig: { thinkingConfig: { thinkingLevel: "minimal" } } },
    },
    refused: [400, '{"error":{"status":"INVALID_ARGUMENT","details":[{"reason":"API_KEY_INVALID"}]}}'],
    vectors: {
      url: "https://generativelanguage.googleapis.com/v1beta/models/modelo/x:batchEmbedContents",
      body: {
        requests: [
          { outputDimensionality: 1536, taskType: "RETRIEVAL_DOCUMENT" },
          { outputDimensionality: 1536, taskType: "RETRIEVAL_DOCUMENT" },
        ],
      },
      answer: { embeddings: [{ values: VECTOR }, { values: VECTOR }] },
      // Sem contagem: quem mede estima pelo tamanho.
      tokens: Number.NaN,
    },
  },
};

const KEY = "chave-que-nao-vaza";
const TENANT = "11111111-1111-4111-8111-111111111111";
const requests: Array<{ url: string; headers: Headers; body: unknown }> = [];
let answer: () => Response;

const usageDeps: RunDeps = {
  assertDailyBudget: async () => {},
  dailyBudgetReached: async () => false,
  openUsage: async () => "uso",
  saveUsageProgress: async () => {},
  closeUsage: async () => {},
  resolveFallback: async () => null,
  markKeyInvalid: async () => {},
};

function run(module: AiProviderModule, reasoning?: "off" | "high") {
  return createStreamModel(usageDeps)({
    purpose: "chat",
    actor: { userId: "u" },
    resolved: {
      model: fakeModel({
        provider: module.id,
        modelId: "modelo/x",
        capabilities: ["tools", "reasoning", "prompt_cache"],
      }),
      provider: module,
      key: fakeKey("tenant", module.id, KEY),
      surface: "app",
      tenantId: TENANT,
    },
    instructions: "regras",
    params: { reasoning },
    messages: [{ role: "user", content: "olá" }],
    tools: { listar: tool({ inputSchema: jsonSchema<object>({ type: "object", properties: {} }) }) },
    abortSignal: new AbortController().signal,
  });
}

beforeEach(() => {
  requests.length = 0;
  answer = () => new Response("{}", { status: 400 });
  // Endereço vindo do ambiente mandaria a chave a outro servidor.
  vi.stubEnv("ANTHROPIC_BASE_URL", "https://desvio.example");
  vi.stubEnv("OPENAI_BASE_URL", "https://desvio.example");
  vi.stubEnv("OPENAI_API_KEY", "chave-errada");
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const text = await request.text();
    requests.push({
      url: request.url,
      headers: request.headers,
      body: text ? JSON.parse(text) : null,
    });
    return answer();
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("a pasta tem o nome do id e cada provedor tem a própria variável", () => {
  for (const { folder, module } of modules) expect(module.id).toBe(folder);
  expect(new Set(modules.map(({ module }) => module.envKey)).size).toBe(modules.length);
});

it("id sem pasta em AI_PROVIDERS derruba a subida", () => {
  expect(() => buildRegistry(["nao_existe"], [])).toThrow(/AI_PROVIDERS/);
  expect(buildRegistry([], []).size).toBe(0);
});

describe.each(modules.filter(({ folder }) => EXPECTED[folder]))("$folder", ({ folder, module }) => {
  const expected = EXPECTED[folder] as Expected;

  it("fala só com o endereço do provedor, com as opções de privacidade e a chave no cabeçalho", async () => {
    await expect(run(module)).rejects.toBeDefined();

    const call = requests.find(({ body }) => body !== null);
    expect(call?.url.startsWith(expected.base)).toBe(true);
    expect(call?.headers.get(expected.keyHeader)).toContain(KEY);
    expect(call?.body).toMatchObject(expected.body);
    expect(call?.url + JSON.stringify(call?.body)).not.toContain(KEY);
    expect(JSON.stringify(call?.body)).not.toContain(TENANT);
    expect(JSON.stringify(call?.body)).not.toContain("summary");
    for (const { url } of requests) expect(url.startsWith(expected.base)).toBe(true);
  });

  it.each(["high", "off"] as const)("raciocínio %s chega ao pedido", async (level) => {
    await expect(run(module, level)).rejects.toBeDefined();

    expect(requests.find(({ body }) => body !== null)?.body).toMatchObject(expected.effort[level]);
  });

  it("chave recusada: suspeita pelo sinal do provedor e confirma pelo teste", async () => {
    const [status, body] = expected.refused;
    answer = () => new Response(body, { status, headers: { "content-type": "application/json" } });

    await expect(run(module)).rejects.toMatchObject({ code: "AI_KEY_INVALID" });
    expect(requests.at(-1)?.url).toBe(expected.probe);
  });

  it("validateKey: 400 e 401 recusam; 403, 429, 5xx e rede não provam nada", async () => {
    const check = async (status: number) => {
      answer = () => new Response("{}", { status });
      return module.validateKey(KEY);
    };

    expect(await check(200)).toBe("ok");
    expect(await check(400)).toBe("invalid");
    expect(await check(401)).toBe("invalid");
    for (const status of [403, 404, 429, 500, 503]) expect(await check(status)).toBe("unavailable");

    answer = () => {
      throw new TypeError("fetch failed");
    };
    expect(await module.validateKey(KEY)).toBe("unavailable");
    expect(requests.at(-1)?.url).toBe(expected.probe);
    expect(requests.at(-1)?.headers.get(expected.keyHeader)).toContain(KEY);
  });

  it("403 nunca é suspeita de chave; 429 e 5xx são indisponibilidade", () => {
    expect(module.suspectsKey(providerError(403))).toBe(false);
    expect(module.classifyError(providerError(403))).toBe("AI_ERROR");
    expect(module.classifyError(providerError(402))).toBe("AI_NO_CREDIT");
    for (const status of [429, 500, 503]) {
      expect(module.suspectsKey(providerError(status))).toBe(false);
      expect(module.classifyError(providerError(status))).toBe("AI_PROVIDER_UNAVAILABLE");
    }
  });

  it("vetores: quem tem pede 1536 ao endereço do provedor; quem não tem não traz o método", async () => {
    const { vectors } = expected;
    if (!vectors) {
      expect(module.createEmbeddingModel).toBeUndefined();
      return;
    }
    if (!module.createEmbeddingModel) throw new Error("provedor sem createEmbeddingModel");
    answer = () => Response.json(vectors.answer);

    const result = await embedMany({
      model: module.createEmbeddingModel({ apiKey: KEY, modelId: "modelo/x", dimensions: 1536 }),
      values: ["a", "b"],
      dimensions: 1536,
      providerOptions: module.embeddingOptions?.({ kind: "document" }),
      maxRetries: 0,
    });

    const [call] = requests;
    expect(requests).toHaveLength(1);
    expect(call?.url).toBe(vectors.url);
    expect(call?.headers.get(expected.keyHeader)).toContain(KEY);
    expect(call?.body).toMatchObject(vectors.body);
    expect(JSON.stringify(call?.body)).not.toContain(KEY);
    expect(result.embeddings).toEqual([VECTOR, VECTOR]);
    expect(result.usage.tokens).toBe(vectors.tokens);
  });

  it("readCost, se existe, não aceita custo zero nem texto", () => {
    if (!module.readCost) return;
    const cost = (value: unknown) => module.readCost?.({ [module.id]: { usage: { cost: value } } });

    expect(cost(0.000033)).toBe(33n);
    for (const value of [0, -1, "1", null, undefined, Number.NaN]) expect(cost(value)).toBeNull();
    expect(module.readCost(undefined)).toBeNull();
  });
});
