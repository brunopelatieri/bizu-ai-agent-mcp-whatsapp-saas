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

  it("no chat e nos agentes o código não existe: nada abre, nada escreve", async () => {
    for (const via of ["assistant", "agent"] as const) {
      const { confirmations, run, ask } = world();
      const confirmacao = await ask({ nome: "Depois" });
      for (const args of [{ nome: "Depois" }, { nome: "Depois", confirmacao }]) {
        const { outcome, calls } = await run(args, {
          principal: { via },
          access: { autonomous: ["renomear_coisa"] },
        });
        expect(outcome, via).toMatchObject({ code: "erro_interno" });
        expect(wrote(calls), via).toBe(false);
      }
      expect(confirmations.rows).toMatchObject([{ via: "mcp", status: "pending" }]);
    }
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
