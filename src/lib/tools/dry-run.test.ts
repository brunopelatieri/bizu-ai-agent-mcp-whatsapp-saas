import { describe, expect, it, vi } from "vitest";
import { defineTool } from "@/lib/tools/define-tool";
import { freeText, idField } from "@/lib/tools/fields";
import { ok, textForModel } from "@/lib/tools/outcome";
import { selectTools } from "@/lib/tools/registry";
import { runForTest, testAccess } from "@/lib/tools/testing";
import type { DefinedTool, ToolInput, ToolRoutes, ToolSpec } from "@/lib/tools/types";

/** O que a execução de um agente pede ao núcleo: simular, a lista da versão, a audiência e o contexto. */

const execute = vi.fn();

const make = (name: string, changes: Partial<ToolSpec<ToolInput, ToolRoutes>> = {}): DefinedTool =>
  defineTool({
    name,
    set: "organizacao",
    category: "read",
    permission: null,
    title: "Ferramenta de teste",
    description: "Ferramenta de mentira, usada só para provar a simulação das escritas.",
    input: { nome: freeText("Nome", 20) },
    routes: { coisa: { method: "GET", path: "/api/coisa" } },
    execute: async (ctx: { call: (route: string) => Promise<{ data: unknown }> }) => {
      execute();
      return ok((await ctx.call("coisa")).data);
    },
    ...changes,
  } as unknown as ToolSpec<ToolInput, ToolRoutes>);

const read = make("ler_coisa");
const write = make("criar_coisa", {
  category: "write",
  permission: "customer:create",
  routes: { coisa: { method: "POST", path: "/api/coisa" } },
});
const remove = make("excluir_coisa", {
  category: "delete",
  permission: "customer:delete",
  input: { id: idField("Id") },
  approval: {
    action: "Excluir a coisa",
    route: { method: "DELETE", path: "/api/tags/:id", params: { id: "uuid" } },
    target: { type: "tag", route: "coisa", read: () => null },
  },
  execute: async () => {
    execute();
    return ok({});
  },
});

const permissions = ["customer:create", "customer:delete"];
const simulated = { principal: { via: "agent" as const, dryRun: true as const } };

describe("simulação", () => {
  it.each([
    [write, { nome: "Ana" }],
    [remove, { id: "33333333-3333-4333-8333-333333333333" }],
  ])("$name não roda: devolve o que faria, com os argumentos", async (tool, args) => {
    execute.mockClear();
    const { outcome, calls, records } = await runForTest(tool, args, {
      ...simulated,
      access: { permissions },
    });

    expect(outcome).toMatchObject({
      kind: "refused",
      code: "simulado",
      content: { ferramenta: tool.name, argumentos: args },
    });
    expect(execute).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
    expect(records).toMatchObject([{ outcome: "simulated", code: "simulado" }]);
    expect(textForModel(outcome)).toContain("nada foi alterado");
  });

  it("consulta roda de verdade", async () => {
    const { outcome, calls } = await runForTest(read, { nome: "Ana" }, {
      ...simulated,
      answers: { "GET /api/coisa": { body: { total: 2 } } },
    });

    expect(outcome).toEqual({ kind: "ok", data: { total: 2 } });
    expect(calls).toHaveLength(1);
  });

  it("a ferramenta armada para rodar sozinha também só simula", async () => {
    execute.mockClear();
    const { outcome, calls } = await runForTest(write, { nome: "Ana" }, {
      ...simulated,
      access: { permissions, autonomous: [write.name] },
    });

    expect(outcome).toMatchObject({ kind: "refused", code: "simulado" });
    expect(execute).not.toHaveBeenCalled();
    expect(calls).toEqual([]);
  });

  it("simular não abre o que a pessoa não pode, nem aceita entrada errada", async () => {
    const denied = await runForTest(write, { nome: "Ana" }, { ...simulated, access: { permissions: [] } });
    const locked = await runForTest(write, { nome: "Ana" }, {
      ...simulated,
      access: { permissions, locks: { write: false, configure: false, delete: false } },
    });
    const wrong = await runForTest(write, { nome: 7 }, { ...simulated, access: { permissions } });

    expect([denied, locked, wrong].map(({ outcome }) => (outcome.kind === "ok" ? "ok" : outcome.code))).toEqual([
      "sem_permissao",
      "sem_permissao",
      "entrada_invalida",
    ]);
  });
});

describe("o que a versão deixa ver", () => {
  const names = (changes: Parameters<typeof testAccess>[0]) =>
    selectTools([read, write, remove], testAccess({ permissions, ...changes }), "tenant").map(({ name }) => name);

  it("`only` estreita, e nunca abre", () => {
    expect(names({})).toEqual(["ler_coisa", "criar_coisa", "excluir_coisa"]);
    expect(names({ only: ["ler_coisa"] })).toEqual(["ler_coisa"]);
    expect(names({ only: [] })).toEqual([]);
    expect(names({ only: ["criar_coisa"], permissions: [] })).toEqual([]);
  });

  it("para fora, só a ferramenta marcada", () => {
    expect(names({ audience: "external" })).toEqual([]);
  });

  it("chamar pelo nome o que ficou de fora é recusado", async () => {
    const { outcome, calls } = await runForTest(read, { nome: "Ana" }, { access: { only: [] } });

    expect(outcome).toMatchObject({ code: "sem_permissao" });
    expect(calls).toEqual([]);
  });
});
