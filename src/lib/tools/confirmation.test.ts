import { afterEach, describe, expect, it, vi } from "vitest";
import { defineTool } from "@/lib/tools/define-tool";
import { confirmationField, freeText } from "@/lib/tools/fields";
import { ok, quoted } from "@/lib/tools/outcome";
import { memoryConfirmations, runForTest } from "@/lib/tools/testing";
import type { DefinedTool, Outcome, ToolInput, ToolRoutes, ToolSpec } from "@/lib/tools/types";

/** O portão de escrita. O mesmo contra o banco, com duas chamadas ao mesmo tempo: `tests/db/tool-confirmation.test.ts`. */

vi.mock("@/lib/env", () => ({ getEnv: () => ({ TOOL_CONFIRMATION_TTL_MIN: 5 }) }));

type Loose = Partial<ToolSpec<ToolInput, ToolRoutes>>;
const renaming = (changes: Loose = {}): DefinedTool =>
  defineTool({
    name: "renomear_coisa",
    set: "organizacao",
    category: "write",
    permission: null,
    confirmation: "token",
    title: "Renomear coisa",
    description: "Ferramenta de teste do portão de confirmação.",
    input: {
      nome: freeText("Nome", 50),
      nota: freeText("Nota", 50).optional(),
      confirmacao: confirmationField(),
    },
    routes: {
      ler: { method: "GET", path: "/api/coisa" },
      gravar: { method: "PATCH", path: "/api/coisa" },
    },
    execute: async (ctx, args) => {
      const read = await ctx.call("ler");
      if (!read.ok) return read.failure;
      const { nome } = read.data as { nome: string };
      const pending = await ctx.requireConfirmation(
        args,
        { title: "Renomear", lines: [`De ${quoted(nome)} para ${quoted(args.nome)}`] },
        { state: { nome } },
      );
      if (pending) return pending;
      const response = await ctx.call("gravar", { body: { nome: args.nome } });
      return response.ok ? ok({ feito: true }) : response.failure;
    },
    ...changes,
  } as ToolSpec<ToolInput, ToolRoutes>);

const contentOf = (outcome: Outcome) => (outcome.kind === "ok" ? {} : outcome.content);
type Options = Parameters<typeof runForTest>[2];

/** O mundo de um teste: a coisa e as confirmações abertas. */
function world(tool = renaming()) {
  const confirmations = memoryConfirmations();
  const thing = { nome: "Antes" };
  const run = (args: Record<string, unknown>, options: Options = {}, called = tool) =>
    runForTest(called, args, {
      answers: { "GET /api/coisa": () => ({ body: { ...thing } }), "PATCH /api/coisa": { body: {} } },
      confirmations,
      ...options,
    });
  const ask = async (args: Record<string, unknown>, options?: Options) =>
    contentOf((await run(args, options)).outcome).confirmacao as string;
  return { confirmations, thing, run, ask };
}

const wrote = (calls: { method: string }[]) => calls.some(({ method }) => method !== "GET");
const INVALID = { kind: "refused", code: "confirmacao_invalida" };

afterEach(() => vi.useRealTimers());

describe("confirmação por código", () => {
  it("a primeira chamada devolve o resumo e não escreve", async () => {
    const { confirmations, run } = world();
    const { outcome, calls, records, audits } = await run({ nome: "Depois" });
    expect(outcome).toMatchObject({
      kind: "refused",
      code: "confirmacao_pendente",
      content: {
        resumo: { titulo: "Renomear", linhas: ['De "Antes" para "Depois"'] },
        confirmacao: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
        vence_em: expect.any(String),
      },
    });
    expect(wrote(calls)).toBe(false);
    expect(audits).toEqual([]);
    expect(records).toMatchObject([{ outcome: "refused", code: "confirmacao_pendente" }]);

    // O registro não guarda o código, o argumento nem o resumo.
    const saved = JSON.stringify(confirmations.rows);
    for (const secret of [contentOf(outcome).confirmacao as string, "Antes", "Depois"]) {
      expect(saved).not.toContain(secret);
    }
  });

  it("com o código, escreve uma vez e fecha o registro; usado, não vale de novo", async () => {
    const { confirmations, run, ask } = world();
    const confirmacao = await ask({ nome: "Depois" });
    const done = await run({ nome: "Depois", confirmacao });
    expect(done.outcome).toEqual({ kind: "ok", data: { feito: true } });
    expect(done.calls.at(-1)).toMatchObject({ method: "PATCH", body: { nome: "Depois" } });
    expect(confirmations.rows).toMatchObject([{ status: "executed", outcomeCode: null }]);

    const again = await run({ nome: "Depois", confirmacao });
    expect(again.outcome).toMatchObject(INVALID);
    expect(wrote(again.calls)).toBe(false);
  });

  it.each<[string, Record<string, unknown>, Options]>([
    ["outro argumento", { nome: "Outro" }, {}],
    ["argumento a mais", { nome: "Depois", nota: "x" }, {}],
    ["outra conexão", { nome: "Depois" }, { principal: { viaId: crypto.randomUUID() } }],
    ["outra pessoa", { nome: "Depois" }, { principal: { userId: crypto.randomUUID() } }],
    ["outra organização", { nome: "Depois" }, { principal: { tenantId: crypto.randomUUID() } }],
  ])("código de %s: recusa, e o código segue valendo para o pedido certo", async (_name, args, options) => {
    const { run, ask } = world();
    const confirmacao = await ask({ nome: "Depois" });
    const refused = await run({ ...args, confirmacao }, options);
    expect(refused.outcome).toMatchObject(INVALID);
    expect(wrote(refused.calls)).toBe(false);
    expect((await run({ nome: "Depois", confirmacao })).outcome.kind).toBe("ok");
  });

  it("código de outra ferramenta, inventado ou vazio: recusa sem dizer o motivo", async () => {
    const { run, ask } = world();
    const confirmacao = await ask({ nome: "Depois" });
    const other = await run({ nome: "Depois", confirmacao }, {}, renaming({ name: "renomear_outra" }));
    const invented = await run({ nome: "Depois", confirmacao: "sim" });
    const empty = await run({ nome: "Depois", confirmacao: "" });
    expect(other.outcome).toMatchObject(INVALID);
    expect(invented.outcome).toEqual(other.outcome);
    expect(empty.outcome).toEqual(other.outcome);
  });

  it("o estado mudou entre as duas chamadas: recusa", async () => {
    const { thing, run, ask } = world();
    const confirmacao = await ask({ nome: "Depois" });
    thing.nome = "Outra pessoa mudou";
    const { outcome, calls } = await run({ nome: "Depois", confirmacao });
    expect(outcome).toMatchObject(INVALID);
    expect(wrote(calls)).toBe(false);
  });

  it("vencido: recusa", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { run, ask } = world();
    const confirmacao = await ask({ nome: "Depois" });
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
    expect((await run({ nome: "Depois", confirmacao })).outcome).toMatchObject(INVALID);
  });

  it("a ordem dos argumentos não importa", async () => {
    const { run, ask } = world();
    const confirmacao = await ask({ nome: "Depois", nota: "x" });
    expect((await run({ confirmacao, nota: "x", nome: "Depois" })).outcome.kind).toBe("ok");
  });

  it("a rota recusou depois do código: falha com o código dela, e o código foi gasto", async () => {
    const { confirmations, run, ask } = world();
    const confirmacao = await ask({ nome: "Depois" });
    const answers = {
      "GET /api/coisa": { body: { nome: "Antes" } },
      "PATCH /api/coisa": { status: 403, body: { code: "TENANT_READ_ONLY", error: "Somente leitura." } },
    };
    const { outcome } = await run({ nome: "Depois", confirmacao }, { answers });
    expect(outcome).toMatchObject({ code: "organizacao_bloqueada", content: { motivo: "Somente leitura." } });
    expect(confirmations.rows).toMatchObject([{ status: "failed", outcomeCode: "organizacao_bloqueada" }]);
    expect((await run({ nome: "Depois", confirmacao })).outcome).toMatchObject(INVALID);
  });

  it("a escrita passou do prazo: o desfecho é desconhecido, nunca feito nem falho", async () => {
    const { confirmations, run, ask } = world();
    const confirmacao = await ask({ nome: "Depois" });
    const { outcome } = await run(
      { nome: "Depois", confirmacao },
      {
        timeoutMs: 20,
        answers: {
          "GET /api/coisa": { body: { nome: "Antes" } },
          "PATCH /api/coisa": () => new Promise((resolve) => setTimeout(() => resolve({}), 60)),
        },
      },
    );
    expect(outcome).toMatchObject({ code: "tempo_esgotado" });
    expect(confirmations.rows).toMatchObject([{ status: "executing" }]);
  });

  it("não fechar o registro não muda a resposta de quem já escreveu", async () => {
    const { confirmations, run, ask } = world();
    const confirmacao = await ask({ nome: "Depois" });
    vi.spyOn(console, "error").mockImplementation(() => {});
    confirmations.store.settle = async () => {
      throw new Error("banco fora");
    };
    expect((await run({ nome: "Depois", confirmacao })).outcome.kind).toBe("ok");
  });

  it("ferramenta que confirma um recorte dos argumentos não escreve", async () => {
    const { run } = world(
      renaming({
        execute: async (ctx, args) => {
          const pending = await ctx.requireConfirmation({ nome: args.nome }, { title: "x", lines: [] });
          return pending ?? ok({});
        },
      }),
    );
    expect((await run({ nome: "a", nota: "b" })).outcome).toMatchObject({ code: "erro_interno" });
  });

  it("nos agentes a confirmação não existe: nada abre, nada escreve", async () => {
    const { confirmations, run, ask } = world();
    const confirmacao = await ask({ nome: "Depois" });
    for (const args of [{ nome: "Depois" }, { nome: "Depois", confirmacao }]) {
      const { outcome, calls } = await run(args, {
        principal: { via: "agent" },
        access: { autonomous: ["renomear_coisa"] },
      });
      expect(outcome).toMatchObject({ code: "erro_interno" });
      expect(wrote(calls)).toBe(false);
    }
    expect(confirmations.rows).toMatchObject([{ via: "mcp", status: "pending" }]);
  });
});

/** A que só acrescenta: no MCP grava direto; no chat, o cartão sai do `preview`. */
const adding = (changes: Loose = {}) =>
  renaming({
    name: "criar_coisa",
    confirmation: "none",
    input: { nome: freeText("Nome", 50) },
    routes: { gravar: { method: "PATCH", path: "/api/coisa" } },
    preview: {
      routes: { ler: { method: "GET", path: "/api/coisa" } },
      describe: async (ctx, args) => {
        const read = await ctx.call("ler");
        return read.ok ? { title: "Criar", lines: [quoted(args.nome)] } : read.failure;
      },
    },
    execute: async (ctx, args) => {
      const response = await ctx.call("gravar", { body: { nome: args.nome } });
      return response.ok ? ok({ feito: true }) : response.failure;
    },
    ...changes,
  });

describe("confirmação por clique (chat)", () => {
  const chat = { principal: { via: "assistant" as const } };
  /** O pedido do modelo e os cliques nele. */
  async function asked(tool = renaming(), access?: NonNullable<Options>["access"]) {
    const { run, ...rest } = world(tool);
    const { outcome, calls } = await run({ nome: "Depois" }, { ...chat, access });
    const confirmationId = contentOf(outcome).confirmacao_id as string;
    const click = (options: Options = {}, args: Record<string, unknown> = { nome: "Depois" }, called = tool) =>
      run(args, { confirmationId, ...options, principal: { ...chat.principal, ...options.principal } }, called);
    return { ...rest, run, outcome, calls, click };
  }

  it("a chamada do modelo abre o pedido, sem código e sem escrever", async () => {
    const { outcome, calls, confirmations } = await asked();
    expect(outcome).toMatchObject({
      code: "confirmacao_pendente",
      content: { resumo: { titulo: "Renomear", linhas: ['De "Antes" para "Depois"'] } },
    });
    expect(contentOf(outcome)).not.toHaveProperty("confirmacao");
    expect(contentOf(outcome).confirmacao_id).toBe(confirmations.rows[0]?.id);
    expect(wrote(calls)).toBe(false);
  });

  it("código nunca vale: nem o do MCP, nem o id do pedido, nem o que o modelo inventar", async () => {
    const { run, ask, outcome, confirmations } = await asked();
    const mcp = await ask({ nome: "Depois" });
    for (const confirmacao of [mcp, contentOf(outcome).confirmacao_id, "sim", ""]) {
      const tried = await run({ nome: "Depois", confirmacao }, chat);
      expect(tried.outcome).toMatchObject(INVALID);
      expect(wrote(tried.calls)).toBe(false);
    }
    expect(confirmations.rows.map(({ status }) => status)).toEqual(["pending", "pending"]);
  });

  it("repetir a chamada não executa: abre outro pedido", async () => {
    const { run, confirmations } = await asked();
    const again = await run({ nome: "Depois" }, chat);
    expect(again.outcome).toMatchObject({ code: "confirmacao_pendente" });
    expect(wrote(again.calls)).toBe(false);
    expect(confirmations.rows).toHaveLength(2);
  });

  it.each([["com confirmação no MCP", renaming()], ["que no MCP grava direto", adding()]])(
    "o clique executa uma vez a ferramenta %s; o segundo só lê o desfecho",
    async (_name, tool) => {
      const { click, calls, confirmations } = await asked(tool);
      expect(wrote(calls)).toBe(false);

      const first = await click();
      expect(first.clicked).toMatchObject({ status: "executed", ran: true, outcome: { kind: "ok" } });
      expect(first.calls.filter(({ method }) => method === "PATCH")).toHaveLength(1);
      expect(confirmations.rows).toMatchObject([{ status: "executed" }]);

      const second = await click();
      expect(second.clicked).toMatchObject({ status: "executed", ran: false });
      expect(second.calls).toEqual([]);
    },
  );

  it.each<[string, Options, Record<string, unknown>?, DefinedTool?]>([
    ["outra pessoa", { principal: { userId: crypto.randomUUID() } }],
    ["outra conversa", { principal: { viaId: crypto.randomUUID() } }],
    ["outra organização", { principal: { tenantId: crypto.randomUUID() } }],
    ["id que não existe", { confirmationId: crypto.randomUUID() }],
    ["outra ferramenta", {}, undefined, renaming({ name: "renomear_outra" })],
  ])("clique de %s: nada roda, e o pedido segue esperando a pessoa certa", async (_name, options, args, tool) => {
    const { click, confirmations } = await asked();
    const wrong = await click(options, args, tool);
    expect(wrong.clicked).toMatchObject({ status: "expired", ran: false });
    expect(wrong.calls).toEqual([]);
    expect(confirmations.rows).toMatchObject([{ status: "pending" }]);
    expect((await click()).clicked).toMatchObject({ status: "executed" });
  });

  it("argumentos diferentes dos que a pessoa viu: gasta o pedido e não escreve", async () => {
    const { click, confirmations } = await asked();
    const { clicked, calls } = await click({}, { nome: "Outro" });
    expect(clicked).toMatchObject({ status: "failed", outcomeCode: "confirmacao_invalida" });
    expect(wrote(calls)).toBe(false);
    expect(confirmations.rows).toMatchObject([{ status: "failed" }]);
  });

  it("o estado mudou depois do cartão: não escreve", async () => {
    const { thing, click } = await asked();
    thing.nome = "Outra pessoa mudou";
    const { clicked, calls } = await click();
    expect(clicked).toMatchObject({ status: "failed", outcomeCode: "confirmacao_invalida" });
    expect(wrote(calls)).toBe(false);
  });

  it("vencido: nada roda", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { click } = await asked();
    vi.setSystemTime(Date.now() + 5 * 60_000 + 1);
    const { clicked, calls } = await click();
    expect(clicked).toMatchObject({ status: "expired", ran: false });
    expect(calls).toEqual([]);
  });

  it("a pessoa perdeu a permissão ou a escrita foi desligada: falha sem escrever", async () => {
    const permissions = ["customer:update"];
    const closed = { write: false, configure: false, delete: false };
    for (const access of [{ permissions: [] }, { permissions, locks: closed }]) {
      const { click } = await asked(renaming({ permission: "customer:update" }), { permissions });
      const { clicked, calls } = await click({ access });
      expect(clicked).toMatchObject({ status: "failed" });
      expect(wrote(calls)).toBe(false);
    }
  });

  it("a rota recusou: falhou, com o código dela, e nunca feito", async () => {
    const { click } = await asked();
    const { clicked } = await click({
      answers: {
        "GET /api/coisa": { body: { nome: "Antes" } },
        "PATCH /api/coisa": { status: 403, body: { code: "TENANT_READ_ONLY", error: "Somente leitura." } },
      },
    });
    expect(clicked?.outcome.kind).toBe("refused");
    expect(clicked?.status).toBe("failed");
  });

  it("a escrita passou do prazo: desconhecido, e o clique seguinte não repete", async () => {
    const { click, confirmations } = await asked();
    const slow = await click({
      timeoutMs: 20,
      answers: {
        "GET /api/coisa": { body: { nome: "Antes" } },
        "PATCH /api/coisa": () => new Promise((resolve) => setTimeout(() => resolve({}), 60)),
      },
    });
    expect(slow.clicked).toMatchObject({ status: "unknown" });
    expect(confirmations.rows).toMatchObject([{ status: "executing" }]);

    const again = await click();
    expect(again.clicked).toMatchObject({ status: "unknown", ran: false });
    expect(again.calls).toEqual([]);
  });

  it("só o chat da organização clica, e só em escrita", async () => {
    for (const principal of [{ via: "mcp" as const }, { via: "agent" as const }]) {
      const { click, confirmations } = await asked();
      await expect(click({ principal })).rejects.toThrow();
      expect(confirmations.rows).toMatchObject([{ status: "pending" }]);
    }
  });

  it("resumo que não cabe no cartão é recusado: ninguém confirma o que não leu", async () => {
    const lines = Array.from({ length: 60 }, () => "x".repeat(200));
    const { outcome, confirmations } = await asked(
      adding({ preview: { routes: {}, describe: async () => ({ title: "Criar", lines }) } }),
    );
    expect(outcome).toMatchObject({ code: "entrada_invalida" });
    expect(confirmations.rows).toEqual([]);
  });

  it("sem `preview`, o cartão mostra os argumentos, inteiros", async () => {
    const tool = adding({ preview: undefined, input: { nome: freeText("Nome", 500) } });
    const { outcome } = await world(tool).run({ nome: "a".repeat(300) }, chat);
    const { titulo, linhas } = contentOf(outcome).resumo as { titulo: string; linhas: string[] };
    expect(titulo).toBe(tool.title);
    expect(linhas).toEqual([`nome: "${"a".repeat(300)}"`]);
  });

  it("no que o MCP grava direto, o que o cartão mostrou também tem de valer no clique", async () => {
    const describe = async (ctx: { call(route: string): Promise<unknown> }) => ({
      title: "Criar",
      lines: [quoted(((await ctx.call("ler")) as { data: { nome?: string } }).data.nome)],
    });
    const preview = { routes: { ler: { method: "GET", path: "/api/coisa" } as const }, describe };
    const { click } = await asked(adding({ preview }));
    const { clicked, calls } = await click({ answers: { "GET /api/coisa": { body: { nome: "Outra" } } } });
    expect(clicked).toMatchObject({ status: "failed", outcomeCode: "confirmacao_invalida" });
    expect(wrote(calls)).toBe(false);
  });

  it("a rota falhou por dentro: não se sabe, e a tela não diz que não foi feito", async () => {
    const { click, confirmations } = await asked();
    const { clicked } = await click({
      answers: { "GET /api/coisa": { body: { nome: "Antes" } }, "PATCH /api/coisa": { status: 500 } },
    });
    expect(clicked).toMatchObject({ status: "unknown", outcome: { code: "desfecho_desconhecido" } });
    expect(confirmations.rows).toMatchObject([{ status: "executing" }]);
  });
});

describe("orçamento de escrita", () => {
  const spent = async () => ({ allowed: false, retryAfter: 30 });

  it("o resumo conta, e a consulta não", async () => {
    const { run } = world();
    const { outcome, calls } = await run({ nome: "a" }, { writeBudget: spent });
    expect(outcome).toMatchObject({ code: "limite_de_chamadas", content: { tente_em_segundos: 30 } });
    expect(calls).toHaveLength(0);

    const reading = defineTool({
      name: "ler_coisa",
      set: "organizacao",
      category: "read",
      permission: null,
      title: "Ler coisa",
      description: "Consulta de teste do orçamento de escrita.",
      input: {},
      routes: { ler: { method: "GET", path: "/api/coisa" } },
      execute: async (ctx) => {
        const response = await ctx.call("ler");
        return response.ok ? ok({}) : response.failure;
      },
    });
    expect((await run({}, { writeBudget: spent }, reading)).outcome.kind).toBe("ok");
  });
});
