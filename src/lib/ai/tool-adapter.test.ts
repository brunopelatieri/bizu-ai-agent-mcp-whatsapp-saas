import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toAiSdkTools, toolStops } from "@/lib/ai/tool-adapter";
import { TOOLS } from "@/lib/tools/catalog";
import { defineTool } from "@/lib/tools/define-tool";
import { confirmationField, idField } from "@/lib/tools/fields";
import { ok, refused, textForModel } from "@/lib/tools/outcome";
import { runTool, type ToolEnv } from "@/lib/tools/registry";
import { testAccess, testPrincipal } from "@/lib/tools/testing";

const MAX_STEPS = 8;
vi.mock("@/lib/env", () => ({ getEnv: () => ({ AI_MAX_STEPS: MAX_STEPS }) }));
vi.mock("@/lib/tools/registry", async (original) => ({
  ...(await original<typeof import("@/lib/tools/registry")>()),
  runTool: vi.fn(),
}));

const run = vi.mocked(runTool);
const env: ToolEnv = { principal: testPrincipal({ via: "assistant" }), access: testAccess() };
const allowed = async () => env;

beforeEach(() => {
  run.mockResolvedValue(ok({ itens: [] }));
});
afterEach(() => {
  run.mockReset();
  vi.restoreAllMocks();
});

type Runnable = { execute: (args: unknown, options: object) => Promise<string> };
const call = (tools: object, name: string, args: unknown = {}, options: object = {}) =>
  (tools as Record<string, Runnable>)[name]?.execute(args, options);

const schemaOf = (tool: unknown) =>
  (tool as { inputSchema: { jsonSchema: Record<string, unknown> } }).inputSchema.jsonSchema;

describe("do núcleo para o AI SDK", () => {
  it("toda ferramenta do catálogo vira uma do modelo, na mesma ordem", () => {
    const tools = toAiSdkTools(TOOLS, { env: allowed, maxCalls: 16, maxOutputBytes: 10_000 });

    expect(Object.keys(tools)).toEqual(TOOLS.map(({ name }) => name));
    for (const tool of TOOLS) {
      expect(tools[tool.name]).toMatchObject({ title: tool.title, description: tool.description });
      expect(schemaOf(tools[tool.name]), tool.name).toMatchObject({ type: "object" });
    }
  });

  it("o código de confirmação não aparece para o modelo", () => {
    const tool = defineTool({
      name: "mudar_algo",
      set: "clientes",
      category: "write",
      permission: "customer:update",
      confirmation: "token",
      title: "Mudar algo",
      description: "Muda algo de mentira, só neste teste, e pede confirmação antes de gravar.",
      input: { id: idField("Id de algo"), confirmacao: confirmationField() },
      routes: { algo: { method: "PATCH", path: "/api/customers/:id", params: { id: "uuid" } } },
      execute: async () => ok({}),
    } as Parameters<typeof defineTool>[0]);
    expect(JSON.stringify(tool.jsonSchema)).toContain("confirmacao");

    const schema = schemaOf(toAiSdkTools([tool], { env: allowed, maxCalls: 1, maxOutputBytes: 10_000 }).mudar_algo);
    expect(JSON.stringify(schema)).not.toContain("confirmacao");
    expect(Object.keys(schema.properties as object)).toEqual(["id"]);
  });

  it("executa pelo núcleo, com o acesso relido, e devolve o texto do desfecho", async () => {
    const tools = toAiSdkTools(TOOLS, { env: allowed, maxCalls: 16, maxOutputBytes: 10_000 });
    run.mockResolvedValueOnce(ok({ total: 3 }));
    run.mockResolvedValueOnce(refused("sem_permissao", { mensagem: "Não pode." }));

    expect(await call(tools, "buscar_clientes", { busca: "ana" })).toBe('{"total":3}');
    expect(JSON.parse((await call(tools, "ler_assinatura")) ?? "")).toEqual({
      codigo: "sem_permissao",
      mensagem: "Não pode.",
    });
    expect(run.mock.calls[0]).toEqual([
      TOOLS.find(({ name }) => name === "buscar_clientes"),
      { busca: "ana" },
      env,
    ]);
  });

  it("acesso caído ou turno parado: a ferramenta não roda", async () => {
    const lost = toAiSdkTools(TOOLS, { env: async () => null, maxCalls: 16, maxOutputBytes: 10_000 });
    expect(await call(lost, "buscar_clientes")).toContain("sem_permissao");

    const tools = toAiSdkTools(TOOLS, { env: allowed, maxCalls: 16, maxOutputBytes: 10_000 });
    const abortSignal = AbortSignal.abort();
    expect(await call(tools, "buscar_clientes", {}, { abortSignal })).toContain("sem_permissao");
    expect(run).not.toHaveBeenCalled();
  });

  it("nunca lança, e o erro não chega ao modelo", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const tools = toAiSdkTools(TOOLS, {
      env: async () => {
        throw new Error("SEGREDO do banco");
      },
      maxCalls: 16, maxOutputBytes: 10_000,
    });
    const text = await call(tools, "buscar_clientes");

    expect(text).toContain("erro_interno");
    expect(text).not.toContain("SEGREDO");
  });

  it("o teto vale também para chamadas do mesmo passo, que rodam juntas", async () => {
    const tools = toAiSdkTools(TOOLS, { env: allowed, maxCalls: 3, maxOutputBytes: 10_000 });
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => call(tools, "listar_equipe")),
    );

    expect(run).toHaveBeenCalledTimes(3);
    expect(answers.filter((text) => text?.includes("limite_de_chamadas"))).toHaveLength(2);
  });
});

describe("quem conduz a execução", () => {
  it("vê cada chamada, com o que foi ao modelo, também a recusada", async () => {
    const seen: Array<[string, unknown, string, string]> = [];
    const tools = toAiSdkTools(TOOLS, {
      env: allowed,
      maxCalls: 1,
      maxOutputBytes: 10_000,
      onCall: async ({ tool, args, outcome, text }) => {
        seen.push([tool.name, args, outcome.kind === "ok" ? "ok" : outcome.code, text]);
      },
    });
    const first = await call(tools, "listar_equipe", { pagina: 1 });
    const second = await call(tools, "listar_equipe");

    expect(seen).toEqual([
      ["listar_equipe", { pagina: 1 }, "ok", first],
      ["listar_equipe", {}, "limite_de_chamadas", second],
    ]);
  });

  it("o teto de escritas não gasta as consultas", async () => {
    const reading = TOOLS.find(({ name }) => name === "listar_equipe");
    if (!reading) throw new Error("ferramenta de teste sumiu");
    const writing = { ...reading, name: "criar_algo", category: "write" as const };
    const tools = toAiSdkTools([reading, writing], {
      env: allowed,
      maxCalls: 10,
      maxWrites: 1,
      maxOutputBytes: 10_000,
    });

    expect(await call(tools, "criar_algo")).not.toContain("limite_de_chamadas");
    expect(await call(tools, "criar_algo")).toContain("limite_de_chamadas");
    expect(await call(tools, "listar_equipe")).not.toContain("limite_de_chamadas");
  });
});

describe("um pedido por mensagem", () => {
  const reading = TOOLS.find(({ name }) => name === "listar_equipe") as (typeof TOOLS)[number];
  const writing = { ...reading, name: "criar_algo", category: "write" as const };
  const pending = refused("confirmacao_pendente", { confirmacao_id: "1", resumo: { titulo: "x".repeat(900) } });
  const bound = (maxOutputBytes = 10_000) =>
    toAiSdkTools([reading, writing], { env: allowed, maxCalls: 16, maxOutputBytes });

  it("aberto o primeiro, os outros do mesmo passo nem chegam ao núcleo; a consulta segue", async () => {
    const tools = bound();
    run.mockImplementation(async (tool) => (tool.name === "criar_algo" ? pending : ok({ total: 3 })));
    const [first, second, third, read] = await Promise.all([
      call(tools, "criar_algo"),
      call(tools, "criar_algo"),
      call(tools, "criar_algo"),
      call(tools, "listar_equipe"),
    ]);

    expect(first).toContain("confirmacao_pendente");
    expect(second).toContain("aguardando_decisao");
    expect(third).toContain("aguardando_decisao");
    expect(read).toBe('{"total":3}');
    expect(run.mock.calls.filter(([tool]) => tool.name === "criar_algo")).toHaveLength(1);
  });

  it("a escrita que não abriu pedido não segura a próxima", async () => {
    const tools = bound();
    run.mockResolvedValueOnce(refused("entrada_invalida")).mockResolvedValueOnce(pending);
    const answers = await Promise.all([call(tools, "criar_algo"), call(tools, "criar_algo")]);

    expect(answers[1]).toContain("confirmacao_pendente");
  });

  it("o pedido já gravado não vira erro de tamanho: ficaria sem cartão", async () => {
    run.mockResolvedValue(pending);
    expect(await call(bound(100), "criar_algo")).toContain("confirmacao_id");
  });
});

describe("tamanho do que volta ao modelo", () => {
  it("soma o turno inteiro; o que não cabe vira erro, e o que ainda cabe passa", async () => {
    const tools = toAiSdkTools(TOOLS, { env: allowed, maxCalls: 16, maxOutputBytes: 1_000 });
    const answer = async (length: number) => {
      run.mockResolvedValue(ok({ nome: "x".repeat(length) }));
      return (await call(tools, "listar_equipe")) ?? "";
    };

    expect(await answer(700)).toContain("xxx");
    const refusedAnswer = await answer(700);
    expect(refusedAnswer).toContain("resposta_grande_demais");
    expect(refusedAnswer).not.toContain("xxx");
    expect(await answer(100)).toContain("xxx");
  });
});

describe("paradas do laço", () => {
  const stopped = async (steps: number[], output: unknown = '{"total":3}') => {
    const input = {
      steps: steps.map((calls) => ({
        toolCalls: Array.from({ length: calls }, () => ({})),
        toolResults: Array.from({ length: calls }, () => ({ output })),
      })),
    };
    const verdicts = await Promise.all(
      toolStops(16).map((stop) => stop(input as unknown as Parameters<typeof stop>[0])),
    );
    return verdicts.some(Boolean);
  };

  it("para no teto de passos e no de chamadas", async () => {
    const oneEach = (count: number) => Array.from({ length: count }, () => 1);

    expect(await stopped(oneEach(MAX_STEPS - 1))).toBe(false);
    expect(await stopped(oneEach(MAX_STEPS))).toBe(true);
    expect(await stopped([8, 7])).toBe(false);
    expect(await stopped([8, 8])).toBe(true);
  });

  it("para com um pedido esperando a pessoa", async () => {
    expect(await stopped([1], textForModel(refused("confirmacao_pendente")))).toBe(true);
    expect(await stopped([1], textForModel(refused("sem_permissao")))).toBe(false);
  });
});

// O schema que chega ao provedor é o portátil do núcleo; aqui só se confere que ele não virou outro.
it("o schema enviado é o do núcleo", () => {
  const tool = TOOLS.find(({ name }) => name === "buscar_clientes");
  const tools = toAiSdkTools(TOOLS, { env: allowed, maxCalls: 1, maxOutputBytes: 10_000 });

  expect(schemaOf(tools.buscar_clientes)).toEqual(tool?.jsonSchema);
});
