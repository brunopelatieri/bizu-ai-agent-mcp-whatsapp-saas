import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { mcpTenantToolSets, MCP_PLATFORM_TOOL_SET } from "@/db/schema/mcp";
import { allPermissions } from "@/lib/auth/permissions";
import { auditInTransaction } from "@/lib/audit";
import { TOOLS } from "@/lib/tools/catalog";
import { defineTool } from "@/lib/tools/define-tool";
import { confirmationField, freeText, idField } from "@/lib/tools/fields";
import { ok } from "@/lib/tools/outcome";
import { selectTools } from "@/lib/tools/registry";
import { TOOL_SETS, type ToolLock, type ToolSet } from "@/lib/tools/sets";
import { runForTest, testAccess } from "@/lib/tools/testing";
import type { DefinedTool, ToolAccess, ToolInput, ToolRoutes, ToolSpec } from "@/lib/tools/types";

const everything = testAccess({ permissions: allPermissions });
const names = (tools: readonly DefinedTool[]) => tools.map(({ name }) => name);

/** O que vai na lista de cada conexão. */
const listed = (tools: readonly DefinedTool[]) =>
  tools.map(({ name, title, description, jsonSchema, annotations }) => ({
    name,
    title,
    description,
    inputSchema: jsonSchema,
    annotations: { title, ...annotations },
  }));

/** Régua conservadora: 3,5 bytes por token. */
const weight = (tools: readonly DefinedTool[]) =>
  Math.ceil(Buffer.byteLength(JSON.stringify(listed(tools))) / 3.5);

/**
 * **Escrita à mão.** Ferramenta nova sem uma linha aqui falha: este diff é o que o revisor lê. Confira
 * o que ela alcança antes de acrescentar o nome.
 */
const EXPECTED: Record<ToolSet, Record<"read" | ToolLock, string[]>> = {
  basico: {
    read: [
      "contexto_da_conexao",
      "ler_plano_e_uso",
      "listar_equipe",
      "listar_etiquetas",
      "listar_campos_adicionais",
      "listar_numeros_de_whatsapp",
    ],
    write: [],
    configure: [],
    delete: [],
  },
  clientes: {
    read: ["buscar_clientes", "ler_cliente"],
    write: [
      "criar_cliente",
      "atualizar_cliente",
      "aplicar_etiqueta_no_cliente",
      "remover_etiqueta_do_cliente",
    ],
    configure: [],
    delete: ["excluir_cliente", "excluir_etiqueta", "excluir_campo_adicional"],
  },
  atendimento: {
    read: ["listar_conversas", "ler_conversa", "ler_mensagens", "listar_conversas_do_contato"],
    write: [
      "assumir_conversa",
      "atribuir_conversa",
      "mudar_situacao_da_conversa",
      "favoritar_mensagem",
      "renomear_contato",
      "vincular_contato_a_cliente",
      "salvar_contato_como_cliente",
    ],
    configure: [],
    delete: [],
  },
  organizacao: {
    read: ["ler_organizacao", "ler_assinatura", "listar_faturas", "listar_auditoria"],
    write: [],
    configure: [],
    delete: [],
  },
  conhecimento: {
    read: ["listar_bases_de_conhecimento", "buscar_na_base_de_conhecimento"],
    write: [],
    configure: [],
    delete: [],
  },
  plataforma: {
    read: [
      "ler_resumo_da_plataforma",
      "listar_organizacoes",
      "ler_organizacao_da_plataforma",
      "listar_planos",
      "listar_usuarios_da_plataforma",
      "ler_usuario_da_plataforma",
    ],
    write: [],
    configure: [],
    delete: [],
  },
  portal: {
    read: ["contexto_do_portal", "ler_meu_cadastro"],
    write: [],
    configure: [],
    delete: [],
  },
};

describe("catálogo", () => {
  it("os nomes, por conjunto e por trava", () => {
    for (const set of TOOL_SETS) {
      for (const category of ["read", "write", "configure", "delete"] as const) {
        expect(
          names(TOOLS.filter((tool) => tool.set === set && tool.category === category)),
          `${set}/${category}`,
        ).toEqual(EXPECTED[set][category]);
      }
    }
    expect(TOOLS).toHaveLength(Object.values(EXPECTED).flatMap((set) => Object.values(set).flat()).length);
  });

  it("a lista que o aplicativo recebe não muda sem alguém ver", () => {
    expect(listed(selectTools(TOOLS, everything))).toMatchSnapshot();
    expect(listed(selectTools(TOOLS, everything, "platform"))).toMatchSnapshot("plataforma");
    expect(listed(selectTools(TOOLS, everything, "portal"))).toMatchSnapshot("portal");
  });

  it("cabe no peso", () => {
    const of = (set: ToolSet, category?: string) =>
      TOOLS.filter((tool) => tool.set === set && (!category || tool.category === category));
    expect(weight(of("basico"))).toBeLessThanOrEqual(2500);
    expect(weight(of("plataforma"))).toBeLessThanOrEqual(2500);
    expect(weight(of("portal"))).toBeLessThanOrEqual(1000);
    for (const set of TOOL_SETS) {
      expect(weight(of(set, "read")), set).toBeLessThanOrEqual(3000);
      expect(weight(of(set)), set).toBeLessThanOrEqual(5000);
    }
    expect(weight(TOOLS.filter(({ scope }) => scope === "tenant"))).toBeLessThanOrEqual(11_000);
  });

  it("os conjuntos do código são os do SQL", () => {
    expect([...TOOL_SETS].sort()).toEqual(
      ["basico", ...mcpTenantToolSets, MCP_PLATFORM_TOOL_SET, "portal"].sort(),
    );
  });
});

type Loose = Partial<ToolSpec<ToolInput, ToolRoutes>>;
const make = (changes: Loose = {}) =>
  defineTool({
    name: "ler_coisa",
    set: "organizacao",
    category: "read",
    permission: null,
    title: "Ler coisa",
    description: "Ferramenta de teste da execução das ferramentas.",
    input: {},
    routes: { coisa: { method: "GET", path: "/api/coisa" } },
    execute: async (ctx) => {
      const response = await ctx.call("coisa");
      return response.ok ? ok(response.data) : response.failure;
    },
    ...changes,
  } as ToolSpec<ToolInput, ToolRoutes>);

const writing = (changes: Loose = {}) =>
  make({
    name: "criar_coisa",
    category: "write",
    input: { nome: freeText("Nome", 20) },
    routes: { coisa: { method: "POST", path: "/api/coisa" } },
    execute: async (ctx, args) => {
      const response = await ctx.call("coisa", { body: args });
      return response.ok ? ok(response.data) : response.failure;
    },
    ...changes,
  });
const removing = make({
  name: "excluir_coisa",
  category: "delete",
  input: { id: idField("Id") },
  approval: {
    action: "Excluir a coisa",
    route: { method: "DELETE", path: "/api/tags/:id", params: { id: "uuid" } },
    target: { type: "tag", route: "coisa", read: () => null },
  },
  execute: async (ctx) => ctx.requestApproval("33333333-3333-4333-8333-333333333333"),
});

const API = { "GET /api/coisa": { body: { a: 1 } }, "POST /api/coisa": { status: 201, body: { id: 1 } } };

describe("selectTools", () => {
  const catalog = [
    make(),
    make({ name: "ler_externa", external: true }),
    make({ name: "ler_clientes", set: "clientes", permission: "customer:read" }),
    make({ name: "ler_dupla", permission: ["inbox:reply", "customer:update"] }),
    writing(),
    make({
      name: "configurar_coisa",
      category: "configure",
      routes: { coisa: { method: "PUT", path: "/api/coisa" } },
    }),
    removing,
    make({
      name: "ler_minha_ficha",
      set: "portal",
      scope: "portal",
      routes: { coisa: { method: "GET", path: "/api/portal/customer" } },
    }),
  ];
  const select = (changes: Partial<ToolAccess>, scope?: "tenant" | "platform" | "portal") =>
    names(selectTools(catalog, testAccess({ permissions: allPermissions, ...changes }), scope));

  it("com tudo aberto, só o escopo separa", () => {
    expect(select({})).toEqual(names(catalog).filter((name) => name !== "ler_minha_ficha"));
    expect(select({}, "portal")).toEqual(["ler_minha_ficha"]);
    expect(select({}, "platform")).toEqual([]);
  });

  it("conjunto, permissão e trava", () => {
    expect(select({ sets: ["clientes"] })).toEqual(["ler_clientes"]);
    expect(select({ sets: [] })).toEqual([]);
    expect(select({ permissions: ["inbox:reply"] })).not.toContain("ler_dupla");
    expect(select({ permissions: ["inbox:reply", "customer:update"] })).toContain("ler_dupla");
    expect(select({ permissions: [] })).not.toContain("ler_clientes");
    const locks = { write: false, configure: false, delete: false };
    expect(select({ locks })).toEqual(["ler_coisa", "ler_externa", "ler_clientes", "ler_dupla"]);
    expect(select({ locks: { ...locks, write: true } })).toContain("criar_coisa");
    expect(select({ locks: { ...locks, write: true } })).not.toContain("configurar_coisa");
    expect(select({ locks: { ...locks, delete: true } })).toContain("excluir_coisa");
  });

  it("only e audience só restringem", () => {
    expect(select({ only: ["criar_coisa", "não_existe"] })).toEqual(["criar_coisa"]);
    expect(select({ only: [] })).toEqual([]);
    expect(select({ audience: "external" })).toEqual(["ler_externa"]);
    expect(select({ audience: "external", only: ["ler_coisa"] })).toEqual([]);
  });
});

describe("runTool", () => {
  it("consulta: devolve os dados e grava uma linha sem conteúdo", async () => {
    const { outcome, records } = await runForTest(make(), {}, { answers: API });
    expect(outcome).toEqual({ kind: "ok", data: { a: 1 } });
    expect(records).toEqual([
      {
        principal: expect.objectContaining({ via: "mcp" }),
        tool: "ler_coisa",
        category: "read",
        outcome: "ok",
        code: null,
        durationMs: expect.any(Number),
      },
    ]);
  });

  describe("entrada", () => {
    const tool = writing({
      input: { nome: freeText("Nome", 20), nota: z.boolean().optional().describe("Nota") },
    });

    it("null e ausente são o mesmo; invisível sai antes de validar", async () => {
      const { calls } = await runForTest(tool, { nome: "Jo\u200b\u0000a\u0303o", nota: null }, { answers: API });
      expect(calls[0]?.body).toEqual({ nome: "João" });
      const empty = await runForTest(tool, { nome: "\u200b" }, { answers: API });
      expect(empty.outcome).toMatchObject({ code: "entrada_invalida" });
      expect((await runForTest(make(), null, { answers: API })).outcome.kind).toBe("ok");
      expect((await runForTest(make(), undefined, { answers: API })).outcome.kind).toBe("ok");
    });

    it.each<[string, unknown]>([
      ["campo que falta", {}],
      ["campo a mais", { nome: "a", outro: 1 }],
      ["tenant_id", { nome: "a", tenant_id: "x" }],
      ["tipo errado", { nome: 1 }],
      ["texto longo", { nome: "a".repeat(21) }],
      ["lista", []],
      ["texto", "nome"],
      ["elementos demais", { nome: "a", outro: Array.from({ length: 6000 }, () => 1) }],
      ["fundo demais", { nome: "a", outro: JSON.parse(`${"[".repeat(3000)}${"]".repeat(3000)}`) }],
    ])("%s: recusa sem gastar orçamento, sem linha e sem chamada", async (_name, args) => {
      const budget = vi.fn(async () => ({ allowed: true, retryAfter: 1 }));
      const { outcome, calls, records } = await runForTest(tool, args, { answers: API, budget });
      expect(outcome).toMatchObject({ kind: "error", code: "entrada_invalida" });
      expect(calls).toHaveLength(0);
      expect(records).toHaveLength(0);
      expect(budget).not.toHaveBeenCalled();
    });

    it("a recusa diz o campo, nunca o valor", async () => {
      const { outcome } = await runForTest(tool, { nome: 12345678900 }, { answers: API });
      expect(JSON.stringify(outcome)).toContain('"campo":"nome"');
      expect(JSON.stringify(outcome)).not.toContain("12345678900");
    });
  });

  it("acima do orçamento: recusa com a espera, com linha e sem chamada", async () => {
    const { outcome, calls, records } = await runForTest(make(), {}, {
      answers: API,
      budget: async () => ({ allowed: false, retryAfter: 42 }),
    });
    expect(outcome).toMatchObject({
      kind: "refused",
      code: "limite_de_chamadas",
      content: { tente_em_segundos: 42 },
    });
    expect(calls).toHaveLength(0);
    expect(records).toMatchObject([{ outcome: "refused", code: "limite_de_chamadas" }]);
  });

  it("sem saber o orçamento, não roda", async () => {
    const { outcome, calls } = await runForTest(make(), {}, {
      answers: API,
      budget: async () => {
        throw new Error("store fora");
      },
    });
    expect(outcome).toMatchObject({ code: "erro_interno" });
    expect(calls).toHaveLength(0);
  });

  it("teto por hora da ferramenta: por origem, não por conversa", async () => {
    const tool = writing({ name: "criar_limitada", hourlyLimit: 2 });
    const run = async (budgetKey: string) => {
      const { outcome } = await runForTest(tool, { nome: "a" }, { answers: API, principal: { budgetKey } });
      return outcome.kind;
    };
    const a = `a:${crypto.randomUUID()}`;
    expect([await run(a), await run(a), await run(a)]).toEqual(["ok", "ok", "refused"]);
    expect(await run(`b:${crypto.randomUUID()}`)).toBe("ok");
  });

  it.each<[string, DefinedTool, unknown, Partial<ToolAccess>]>([
    ["trava fechada", writing(), { nome: "a" }, { locks: { write: false, configure: false, delete: false } }],
    ["conjunto desligado", make(), {}, { sets: ["basico"] }],
    ["sem permissão", make({ permission: "audit:read" }), {}, {}],
    ["fora de only", make(), {}, { only: [] }],
    ["terceiro", make(), {}, { audience: "external" }],
  ])("chamada pelo nome, sem passar em selectTools: %s", async (_name, tool, args, access) => {
    const { outcome, calls, records } = await runForTest(tool, args, { answers: API, access });
    expect(outcome).toMatchObject({ kind: "refused", code: "sem_permissao" });
    expect(calls).toHaveLength(0);
    expect(records).toMatchObject([{ outcome: "refused", code: "sem_permissao" }]);
  });

  it("escopo do principal que não é o da ferramenta: recusa", async () => {
    const { outcome } = await runForTest(make(), {}, {
      answers: API,
      principal: { scope: "platform", tenantId: null },
    });
    expect(outcome).toMatchObject({ code: "sem_permissao" });
  });

  it("nunca lança, e o erro de dentro não chega ao modelo", async () => {
    for (const execute of [
      async () => {
        throw new Error("senha=123 no banco");
      },
      async () => undefined as never,
      async (ctx: { call(name: string): Promise<unknown> }) => ctx.call("nao_declarada") as never,
    ]) {
      const { outcome, records } = await runForTest(make({ execute: execute as never }), {});
      expect(outcome).toMatchObject({ kind: "error", code: "erro_interno" });
      expect(JSON.stringify(outcome)).not.toContain("senha");
      expect(records).toMatchObject([{ outcome: "error", code: "erro_interno" }]);
    }
  });

  it("limpa a saída de toda ferramenta", async () => {
    const answers = { "GET /api/coisa": { body: { nome: "a\u202eb\u200b" } } };
    const { outcome } = await runForTest(make(), {}, { answers });
    expect(outcome).toEqual({ kind: "ok", data: { nome: "ab" } });
  });

  describe("simulação", () => {
    const principal = { via: "agent", dryRun: true } as const;

    it("escrita valida, não chama nada e diz o que faria", async () => {
      const { outcome, calls, records } = await runForTest(writing(), { nome: "a" }, { answers: API, principal });
      expect(outcome).toMatchObject({
        kind: "refused",
        code: "simulado",
        content: { ferramenta: "criar_coisa", argumentos: { nome: "a" } },
      });
      expect(calls).toHaveLength(0);
      expect(records).toMatchObject([{ outcome: "simulated", code: "simulado" }]);
      const invalid = await runForTest(writing(), {}, { answers: API, principal });
      expect(invalid.outcome).toMatchObject({ code: "entrada_invalida" });
      const id = "44444444-4444-4444-8444-444444444444";
      expect((await runForTest(removing, { id }, { principal })).outcome).toMatchObject({ code: "simulado" });
    });

    it("consulta roda de verdade", async () => {
      const { outcome, calls } = await runForTest(make(), {}, { answers: API, principal });
      expect(outcome.kind).toBe("ok");
      expect(calls).toHaveLength(1);
    });
  });

  describe("portão da escrita", () => {
    const confirmed = (execute?: Loose["execute"]) =>
      writing({
        confirmation: "token",
        input: { nome: freeText("Nome", 20), confirmacao: confirmationField() },
        ...(execute ? { execute } : {}),
      });

    it("quem esquece o portão não escreve", async () => {
      const { outcome, calls } = await runForTest(confirmed(), { nome: "a" }, { answers: API });
      expect(outcome).toMatchObject({ code: "erro_interno" });
      expect(calls).toHaveLength(0);
    });

    it("engolir o erro não muda o desfecho", async () => {
      const tool = confirmed(async (ctx) => {
        await ctx.call("coisa", { body: {} }).catch(() => null);
        return ok({ feito: true });
      });
      const { outcome, calls } = await runForTest(tool, { nome: "a" }, { answers: API });
      expect(outcome).toMatchObject({ code: "erro_interno" });
      expect(calls).toHaveLength(0);
    });

    it("pedir aprovação ainda não existe: a falha é fechada", async () => {
      const id = "44444444-4444-4444-8444-444444444444";
      expect((await runForTest(removing, { id })).outcome).toMatchObject({ code: "erro_interno" });
    });

    it("pular a confirmação só onde ela é condicional", async () => {
      const skip: Loose["execute"] = async (ctx, args) => {
        ctx.skipConfirmation();
        const response = await ctx.call("coisa", { body: args });
        return response.ok ? ok(response.data) : response.failure;
      };
      expect((await runForTest(confirmed(skip), { nome: "a" }, { answers: API })).calls).toHaveLength(0);
      const conditional = writing({
        confirmation: "token",
        conditionalConfirmation: true,
        input: { nome: freeText("Nome", 20), confirmacao: confirmationField() },
        execute: skip,
      });
      expect((await runForTest(conditional, { nome: "a" }, { answers: API })).outcome.kind).toBe("ok");
      // No chat a pessoa clica sempre.
      const chat = await runForTest(conditional, { nome: "a" }, { answers: API, principal: { via: "assistant" } });
      expect(chat.outcome).toMatchObject({ code: "erro_interno" });
      expect(chat.calls).toHaveLength(0);
    });

    it("no chat e nos agentes, nem a escrita sem confirmação sai sozinha", async () => {
      for (const via of ["assistant", "agent"] as const) {
        const { outcome, calls } = await runForTest(writing(), { nome: "a" }, { answers: API, principal: { via } });
        expect(outcome, via).toMatchObject({ code: "erro_interno" });
        expect(calls, via).toHaveLength(0);
      }
    });

    it("autonomia vale só para agente, só para write e só para a ferramenta da lista", async () => {
      const run = async (tool: DefinedTool, via: "assistant" | "agent", autonomous: string[]) =>
        (await runForTest(tool, { nome: "a" }, { answers: API, principal: { via }, access: { autonomous } }))
          .calls.length;
      expect(await run(writing(), "agent", ["criar_coisa"])).toBe(1);
      expect(await run(writing(), "agent", ["outra"])).toBe(0);
      expect(await run(writing(), "assistant", ["criar_coisa"])).toBe(0);
      expect(await run(writing({ category: "configure" }), "agent", ["criar_coisa"])).toBe(0);
      expect(await run(confirmed(), "agent", ["criar_coisa"])).toBe(0);
    });
  });

  describe("trilha", () => {
    const tx = { insert: () => ({ values: async () => {} }) } as never;

    it("escrita que nenhuma rota auditou grava tool.write_executed, só com ids", async () => {
      const { audits } = await runForTest(writing(), { nome: "Maria" }, { answers: API });
      expect(audits).toEqual([
        {
          action: "tool.write_executed",
          metadata: { tool: "criar_coisa", via: "mcp", viaId: expect.any(String), routes: 1 },
          // A linha é gravada fora de `runAs`: a origem das colunas vai na entrada.
          origin: { via: "mcp", viaId: expect.any(String) },
        },
      ]);
    });

    it("se a rota auditou, não repete", async () => {
      const { audits } = await runForTest(writing(), { nome: "Maria" }, {
        answers: {
          "POST /api/coisa": async () => {
            await auditInTransaction(tx, "customer.created", { actor: { id: null } });
            return { status: 201 };
          },
        },
      });
      expect(audits).toEqual([]);
    });

    it("escreveu e falhou depois: a trilha fica", async () => {
      const tool = writing({
        execute: async (ctx, args) => {
          await ctx.call("coisa", { body: args });
          throw new Error("depois");
        },
      });
      const { outcome, audits } = await runForTest(tool, { nome: "a" }, { answers: API });
      expect(outcome).toMatchObject({ code: "erro_interno" });
      expect(audits).toHaveLength(1);
    });

    it("consulta e escrita recusada não gravam", async () => {
      expect((await runForTest(make(), {}, { answers: API })).audits).toEqual([]);
      const refusedWrite = { "POST /api/coisa": { status: 409, body: {} } };
      expect((await runForTest(writing(), { nome: "a" }, { answers: refusedWrite })).audits).toEqual([]);
    });
  });
});
