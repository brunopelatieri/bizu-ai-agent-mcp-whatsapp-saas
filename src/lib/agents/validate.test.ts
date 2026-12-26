import { describe, expect, it, vi } from "vitest";
import { emptyDefinition } from "@/lib/agents/definition";
import { type AgentNode, computeReach } from "@/lib/agents/reach";
import type { ToolCatalog } from "@/lib/agents/tool-catalog";
import { getToolCatalog } from "@/lib/agents/tool-catalog";
import { type AgentIssue, validateDefinition, type ValidationContext } from "@/lib/agents/validate";
import type { AgentDefinition } from "@/lib/schemas/agent";

vi.mock("@/lib/env", () => ({ getEnv: () => ({ KNOWLEDGE_ENABLED: true }) }));

/** Um registro de mentira, com as escritas que o de verdade ainda não tem. */
const catalog: ToolCatalog = {
  sets: getToolCatalog().sets,
  tools: [
    { name: "ler_etiquetas", set: "basico", category: "read", title: "Ler etiquetas" },
    { name: "buscar_clientes", set: "clientes", category: "read", title: "Buscar clientes" },
    { name: "criar_cliente", set: "clientes", category: "write", title: "Criar cliente" },
    { name: "excluir_cliente", set: "clientes", category: "delete", title: "Excluir cliente" },
    { name: "ler_auditoria", set: "organizacao", category: "read", title: "Ler auditoria" },
    { name: "buscar_na_base", set: "conhecimento", category: "read", title: "Buscar na base" },
  ],
};

const openCeiling = {
  toolSets: ["basico", "clientes", "atendimento", "organizacao", "conhecimento"],
  writeEnabled: true,
  deleteEnabled: true,
  personalDataEnabled: true,
};

const definition = (patch: Partial<AgentDefinition> = {}): AgentDefinition => ({
  ...emptyDefinition(),
  instructions: "Resuma o pedido.",
  ...patch,
});

const node = (id: string, patch: Partial<AgentDefinition> = {}, status: AgentNode["status"] = "published") => ({
  id,
  name: id.toUpperCase(),
  status,
  definition: definition(patch),
});

const subs = (...ids: string[]) => ids.map((agentId) => ({ agentId, alias: agentId, description: "x" }));

function check(
  subject: AgentDefinition,
  { agents = [], id = "raiz", ...patch }: Partial<Omit<ValidationContext, "agents">> & { agents?: AgentNode[]; id?: string | null } = {},
) {
  return validateDefinition(subject, {
    stage: "publish",
    agent: { id, name: "RAIZ" },
    platform: {
      maxSteps: 12,
      maxDepth: 2,
      budgetMicroUsd: 1_000_000,
      timeoutS: 300,
      maxOutputTokens: 4_096,
    },
    catalog,
    bases: new Map(),
    ceiling: openCeiling,
    model: { usable: true, capabilities: ["tools"] },
    agents: new Map(agents.map((agent) => [agent.id, agent])),
    ...patch,
  });
}

const codes = (issues: AgentIssue[], level: AgentIssue["level"] = "refuse") =>
  issues.filter((issue) => issue.level === level).map((issue) => issue.code);

describe("validação", () => {
  it("aceita uma definição simples", () => {
    expect(check(definition())).toEqual([]);
  });

  describe("credencial nas instruções", () => {
    const leaked = `Use a chave sk-or-v1-${"a1b2".repeat(8)} para consultar.`;

    it.each(["save", "publish"] as const)("é recusada ao %s", (stage) => {
      expect(codes(check(definition({ instructions: leaked }), { stage }))).toEqual([
        "AGENT_CREDENTIAL_IN_INSTRUCTIONS",
      ]);
    });
  });

  it("publicar exige instruções; salvar aceita o rascunho incompleto", () => {
    expect(codes(check(definition({ instructions: " " })))).toEqual(["AGENT_INCOMPLETE"]);
    expect(check(definition({ instructions: "" }), { stage: "save" })).toEqual([]);
  });

  it.each([
    ["passos", { limits: { maxSteps: 13, budgetMicroUsd: null, timeoutS: null } }],
    ["custo", { limits: { maxSteps: 8, budgetMicroUsd: 1_000_001, timeoutS: null } }],
    ["tempo", { limits: { maxSteps: 8, budgetMicroUsd: null, timeoutS: 301 } }],
    ["saída", { params: { maxOutputTokens: 4_097 } }],
  ])("recusa %s acima do teto da plataforma, já ao salvar", (_label, patch) => {
    expect(codes(check(definition(patch), { stage: "save" }))).toEqual(["AGENT_LIMIT_ABOVE_PLATFORM"]);
  });

  describe("modelo", () => {
    const unusable = { usable: false, capabilities: [] };

    it("indisponível: avisa ao salvar e recusa ao publicar", () => {
      const subject = definition({ model: "alfa:sumiu" });

      expect(codes(check(subject, { stage: "save", model: unusable }), "warn")).toEqual([
        "AGENT_MODEL_UNAVAILABLE",
      ]);
      expect(codes(check(subject, { model: unusable }))).toEqual(["AGENT_MODEL_UNAVAILABLE"]);
    });

    it("raciocínio só em modelo que o tem", () => {
      const subject = definition({ params: { reasoning: "high" } });

      expect(codes(check(subject))).toEqual(["AGENT_REASONING_UNSUPPORTED"]);
      expect(check(subject, { model: { usable: true, capabilities: ["reasoning"] } })).toEqual([]);
    });
  });

  describe("ferramentas", () => {
    it("nome e conjunto que não existem: aviso ao salvar, recusa ao publicar", () => {
      const subject = definition({ tools: ["voar"], toolSets: ["foguetes"] });
      const found = ["AGENT_TOOL_SET_UNKNOWN", "AGENT_TOOL_UNKNOWN"];

      expect(codes(check(subject))).toEqual(found);
      expect(codes(check(subject, { stage: "save" }), "warn")).toEqual(found);
    });

    it("o registro de verdade publica o que é de organização, sem nada de configurar", () => {
      const real = getToolCatalog();

      expect(codes(check(definition({ toolSets: ["clientes"] }), { catalog: real }))).toEqual([]);
      expect(codes(check(definition({ toolSets: ["plataforma"] }), { catalog: real }))).toEqual([
        "AGENT_TOOL_SET_UNKNOWN",
      ]);
      expect(real.tools.length).toBeGreaterThan(10);
      expect(new Set(real.tools.map((tool) => tool.category))).not.toContain("configure");
    });

    it.each([
      ["conjunto fora do teto", { toolSets: ["organizacao"] }, { toolSets: ["basico"] }],
      ["dado pessoal desligado", { tools: ["buscar_clientes"] }, { personalDataEnabled: false }],
      ["escrita desligada", { tools: ["criar_cliente"] }, { writeEnabled: false }],
      ["exclusão desligada", { tools: ["excluir_cliente"] }, { deleteEnabled: false }],
    ])("%s só avisa", (_label, patch, ceiling) => {
      const issues = check(definition(patch), { ceiling: { ...openCeiling, ...ceiling } });

      expect(codes(issues)).toEqual([]);
      expect(codes(issues, "warn")).toContain("AGENT_ABOVE_CEILING");
    });

    describe("bases de conhecimento", () => {
      const base = crypto.randomUUID();
      const bases = new Map([[base, { name: "Regras", audience: "internal" as const }]]);
      const subject = (patch: Partial<AgentDefinition> = {}) =>
        definition({ knowledgeBaseIds: [base], tools: ["buscar_na_base"], ...patch });

      it("de fora da organização, ou com o módulo desligado: não publica", () => {
        expect(codes(check(subject()))).toEqual(["AGENT_KNOWLEDGE_UNAVAILABLE"]);
        expect(codes(check(subject(), { stage: "save" }), "warn")).toEqual(["AGENT_KNOWLEDGE_UNAVAILABLE"]);
      });

      it("da organização: publica", () => {
        expect(check(subject(), { bases })).toEqual([]);
      });

      it("interna em agente que fala com clientes: recusa, também ao salvar", () => {
        for (const stage of ["save", "publish"] as const) {
          expect(codes(check(subject({ audience: "external" }), { bases, stage }))).toContain("AGENT_EXTERNAL_RULE");
        }
      });

      it("base sem ferramenta e ferramenta sem base só avisam", () => {
        expect(codes(check(subject({ tools: [] }), { bases }), "warn")).toEqual(["AGENT_KNOWLEDGE_UNUSED"]);
        expect(codes(check(subject({ knowledgeBaseIds: [] }), { bases }), "warn")).toEqual(["AGENT_KNOWLEDGE_EMPTY"]);
      });
    });

    it("gatilho com exclusão na árvore avisa", () => {
      const subject = definition({ surfaces: ["trigger"], tools: ["excluir_cliente"] });

      expect(codes(check(subject), "warn")).toEqual(["AGENT_TRIGGER_DELETE"]);
    });
  });

  describe("sub-agentes", () => {
    it.each([
      ["que não existe", []],
      ["em rascunho", [node("a", {}, "draft")]],
      ["arquivado", [node("a", {}, "archived")]],
      ["que fala com clientes", [node("a", { audience: "external" })]],
    ])("%s: aviso ao salvar, recusa ao publicar", (_label, agents) => {
      const subject = definition({ subagents: subs("a") });

      expect(codes(check(subject, { agents }))).toContain("AGENT_SUBAGENT_UNAVAILABLE");
      expect(codes(check(subject, { agents, stage: "save" }))).toEqual([]);
    });

    it("publicar exige dizer quando delegar", () => {
      const subject = definition({ subagents: [{ agentId: "a", alias: "a", description: "" }] });

      expect(codes(check(subject, { agents: [node("a")] }))).toEqual(["AGENT_INCOMPLETE"]);
    });

    it("recusa ciclo ao salvar e ao publicar, mostrando o caminho", () => {
      const agents = [node("a", { subagents: subs("b") }), node("b", { subagents: subs("raiz") }), node("raiz")];

      for (const stage of ["save", "publish"] as const) {
        const issues = check(definition({ subagents: subs("a") }), { agents, stage });

        expect(codes(issues)).toEqual(["AGENT_DELEGATION_CYCLE"]);
        expect(issues.find((issue) => issue.code === "AGENT_DELEGATION_CYCLE")?.message).toContain(
          "RAIZ → A → B → RAIZ",
        );
      }
    });

    it("recusa delegar a si mesmo", () => {
      const issues = check(definition({ subagents: subs("raiz") }), { agents: [node("raiz")] });

      expect(codes(issues)).toEqual(["AGENT_DELEGATION_CYCLE"]);
    });

    it("conta a profundidade a partir da raiz (0)", () => {
      const two = [node("a", { subagents: subs("b") }), node("b")];
      const three = [node("a", { subagents: subs("b") }), node("b", { subagents: subs("c") }), node("c")];
      const subject = definition({ subagents: subs("a") });

      expect(check(subject, { agents: two })).toEqual([]);
      expect(codes(check(subject, { agents: three }))).toEqual(["AGENT_DELEGATION_DEPTH"]);
      expect(codes(check(subject, { agents: three, stage: "save" }))).toEqual(["AGENT_DELEGATION_DEPTH"]);
      // Agente novo, ainda sem id: mesma conta.
      expect(codes(check(subject, { agents: three, id: null }))).toEqual(["AGENT_DELEGATION_DEPTH"]);
    });

    it("publicar não aprofunda a árvore de quem já chama o agente", () => {
      // topo → meio → raiz; dar um sub-agente à raiz faria a árvore do topo ter 3 níveis.
      const agents = [
        node("topo", { subagents: subs("meio") }),
        node("meio", { subagents: subs("raiz") }),
        node("raiz"),
        node("folha"),
      ];
      const subject = definition({ subagents: subs("folha") });

      expect(codes(check(subject, { agents }))).toEqual(["AGENT_DELEGATION_DEPTH"]);
    });

    it("com a profundidade 0, não há delegação", () => {
      const issues = check(definition({ subagents: subs("a") }), {
        agents: [node("a")],
        platform: {
          maxSteps: 12,
          maxDepth: 0,
          budgetMicroUsd: 1_000_000,
          timeoutS: 300,
          maxOutputTokens: 4_096,
        },
      });

      expect(codes(issues)).toEqual(["AGENT_DELEGATION_DEPTH"]);
    });
  });

  describe("agente que fala com clientes (A19)", () => {
    const reply = {
      disclosure: "Sou o assistente virtual.",
      allowedLinkHosts: [],
      allowedContacts: [],
      maxChars: 600,
      handoffMessage: null,
    };
    const external = (patch: Partial<AgentDefinition> = {}) =>
      definition({ audience: "external", surfaces: ["trigger"], reply, ...patch });

    it("aceita a definição fechada", () => {
      expect(check(external())).toEqual([]);
    });

    it.each([
      ["conjunto de cadastro", { toolSets: ["clientes"] }],
      ["ferramenta avulsa", { tools: ["ler_etiquetas"] }],
      ["sub-agente", { subagents: subs("a") }],
      ["conversa do assistente", { surfaces: ["chat"] as const }],
      ["sem superfície", { surfaces: [] }],
      ["sem a resposta", { reply: null }],
    ])("recusa %s, já ao salvar", (_label, patch) => {
      const issues = check(external(patch as Partial<AgentDefinition>), {
        stage: "save",
        agents: [node("a")],
      });

      expect(codes(issues)).toContain("AGENT_EXTERNAL_RULE");
    });

    it("publicar exige a identificação", () => {
      const subject = external({ reply: { ...reply, disclosure: "" } });

      expect(codes(check(subject))).toEqual(["AGENT_INCOMPLETE"]);
      expect(check(subject, { stage: "save" })).toEqual([]);
    });

    it("agente interno não leva bloco de resposta", () => {
      expect(codes(check(definition({ reply })))).toEqual(["AGENT_EXTERNAL_RULE"]);
    });
  });
});

describe("alcance efetivo", () => {
  const reach = (subject: AgentDefinition, agents: AgentNode[] = []) =>
    computeReach(subject, {
      catalog,
      agents: new Map(agents.map((agent) => [agent.id, agent])),
      agentId: "raiz",
    }).map((tool) => tool.name);

  it("junta conjuntos e avulsas, menos as excluídas, em ordem", () => {
    const subject = definition({
      toolSets: ["clientes"],
      tools: ["ler_etiquetas", "nao_existe"],
      excludeTools: ["excluir_cliente"],
    });

    expect(reach(subject)).toEqual(["buscar_clientes", "criar_cliente", "ler_etiquetas"]);
  });

  it("do sub-agente entra só a leitura, na árvore inteira (A39)", () => {
    const agents = [
      node("a", { toolSets: ["clientes"], subagents: subs("b") }),
      node("b", { toolSets: ["organizacao"], tools: ["criar_cliente"] }),
    ];

    expect(reach(definition({ subagents: subs("a") }), agents)).toEqual([
      "buscar_clientes",
      "ler_auditoria",
    ]);
  });

  it("não se perde em um ciclo que já esteja gravado", () => {
    const agents = [node("a", { toolSets: ["basico"], subagents: subs("raiz", "a") })];

    expect(reach(definition({ subagents: subs("a") }), agents)).toEqual(["ler_etiquetas"]);
  });
});
