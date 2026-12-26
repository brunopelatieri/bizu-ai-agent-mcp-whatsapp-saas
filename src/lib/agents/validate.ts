import { type AgentGraph, computeReach, ownTools } from "@/lib/agents/reach";
import { KNOWLEDGE_TOOL_SET, type ToolCatalog } from "@/lib/agents/tool-catalog";
import { findCredentials } from "@/lib/privacy/patterns";
import type { AgentDefinition } from "@/lib/schemas/agent";

/**
 * Validação ao salvar e ao publicar (`spec-agente.md`, "Validação"). Função pura: quem lê o banco, o
 * catálogo de modelos e o teto é `agent-store.ts`, que passa tudo no contexto. O formato e os tamanhos
 * já vêm conferidos pelo schema Zod. `refuse` impede a ação; `warn` só avisa.
 */

export type AgentIssue = {
  code: string;
  field: keyof AgentDefinition;
  level: "warn" | "refuse";
  message: string;
};

export type ValidationContext = {
  stage: "save" | "publish";
  agent: { id: string | null; name: string };
  /** Tetos da plataforma (variáveis de ambiente). */
  platform: {
    maxSteps: number;
    maxDepth: number;
    budgetMicroUsd: number;
    timeoutS: number;
    maxOutputTokens: number;
  };
  catalog: ToolCatalog;
  /** Teto da organização; `null` para agente modelo da plataforma. */
  ceiling: {
    toolSets: readonly string[];
    writeEnabled: boolean;
    deleteEnabled: boolean;
    personalDataEnabled: boolean;
  } | null;
  /** O modelo escolhido (ou o padrão, com `model: null`) pode rodar? */
  model: { usable: boolean; capabilities: readonly string[] };
  /** Os agentes da organização, com a definição da versão ativa. */
  agents: AgentGraph;
  /** As bases de conhecimento da organização. Vazio com o módulo desligado. */
  bases: ReadonlyMap<string, { name: string; audience: "internal" | "external" }>;
};

const EXTERNAL_TOOL_SETS = new Set([KNOWLEDGE_TOOL_SET]);

type Report = (
  level: AgentIssue["level"],
  code: string,
  field: AgentIssue["field"],
  message: string,
) => void;

export function validateDefinition(
  definition: AgentDefinition,
  context: ValidationContext,
): AgentIssue[] {
  const issues: AgentIssue[] = [];
  const report: Report = (level, code, field, message) => {
    issues.push({ level, code, field, message });
  };
  /** Regra que só avisa no rascunho e impede a publicação. */
  const strict = context.stage === "publish" ? "refuse" : "warn";

  checkText(definition, context, report);
  checkPlatformLimits(definition, context, report);
  checkModel(definition, context, strict, report);
  checkTools(definition, context, strict, report);
  checkDelegation(definition, context, strict, report);
  checkExternal(definition, context, report);

  checkKnowledge(definition, context, strict, report);

  if (
    definition.surfaces.includes("trigger") &&
    computeReach(definition, reachContext(context)).some((tool) => tool.category === "delete")
  ) {
    report(
      "warn",
      "AGENT_TRIGGER_DELETE",
      "surfaces",
      "Em um gatilho, pedir exclusão sempre vai esperar a aprovação de uma pessoa.",
    );
  }

  return issues;
}

const reachContext = (context: ValidationContext) => ({
  catalog: context.catalog,
  agents: context.agents,
  agentId: context.agent.id,
});

function checkText(definition: AgentDefinition, context: ValidationContext, report: Report) {
  if (findCredentials(definition.instructions).length > 0) {
    report(
      "refuse",
      "AGENT_CREDENTIAL_IN_INSTRUCTIONS",
      "instructions",
      "As instruções parecem conter uma senha ou chave de acesso. Retire-a: quem vê o agente lê as instruções.",
    );
  }

  if (context.stage === "publish" && !definition.instructions.trim()) {
    report("refuse", "AGENT_INCOMPLETE", "instructions", "Escreva as instruções.");
  }
}

function checkPlatformLimits(
  { limits, params }: AgentDefinition,
  { platform }: ValidationContext,
  report: Report,
) {
  const above = (value: number | null | undefined, max: number) => value != null && value > max;

  if (above(limits.maxSteps, platform.maxSteps)) {
    report("refuse", "AGENT_LIMIT_ABOVE_PLATFORM", "limits", `No máximo ${platform.maxSteps} passos.`);
  }
  if (above(limits.budgetMicroUsd, platform.budgetMicroUsd)) {
    report(
      "refuse",
      "AGENT_LIMIT_ABOVE_PLATFORM",
      "limits",
      `O custo por execução vai até US$ ${(platform.budgetMicroUsd / 1_000_000).toFixed(2)}.`,
    );
  }
  if (above(limits.timeoutS, platform.timeoutS)) {
    report("refuse", "AGENT_LIMIT_ABOVE_PLATFORM", "limits", `No máximo ${platform.timeoutS} segundos.`);
  }
  if (above(params.maxOutputTokens, platform.maxOutputTokens)) {
    report(
      "refuse",
      "AGENT_LIMIT_ABOVE_PLATFORM",
      "params",
      `A saída máxima vai até ${platform.maxOutputTokens} tokens.`,
    );
  }
}

function checkModel(
  { model, params }: AgentDefinition,
  context: ValidationContext,
  strict: AgentIssue["level"],
  report: Report,
) {
  if (!context.model.usable) {
    report(
      strict,
      "AGENT_MODEL_UNAVAILABLE",
      "model",
      model ? "O modelo escolhido não está disponível." : "Não há modelo padrão disponível.",
    );
    return;
  }

  if (params.reasoning && params.reasoning !== "off" && !context.model.capabilities.includes("reasoning")) {
    report(strict, "AGENT_REASONING_UNSUPPORTED", "params", "Este modelo não tem raciocínio.");
  }
}

function checkTools(
  definition: AgentDefinition,
  { catalog, ceiling }: ValidationContext,
  strict: AgentIssue["level"],
  report: Report,
) {
  const names = new Set(catalog.tools.map((tool) => tool.name));
  const registeredSets = new Set(catalog.tools.map((tool) => tool.set));

  for (const set of definition.toolSets) {
    if (!registeredSets.has(set)) {
      report(strict, "AGENT_TOOL_SET_UNKNOWN", "toolSets", `O conjunto "${set}" ainda não tem ferramentas.`);
    }
  }

  for (const field of ["tools", "excludeTools"] as const) {
    for (const name of definition[field]) {
      if (!names.has(name)) {
        report(strict, "AGENT_TOOL_UNKNOWN", field, `A ferramenta "${name}" não existe.`);
      }
    }
  }

  if (!ceiling) return;

  const above = (field: AgentIssue["field"], what: string) =>
    report("warn", "AGENT_ABOVE_CEILING", field, `${what} não vai rodar com o teto atual da organização.`);
  const allowed = new Set(ceiling.toolSets);
  const tools = ownTools(definition, catalog);
  const personal = new Set(catalog.sets.filter((set) => set.personalData).map((set) => set.id));

  for (const set of new Set([...definition.toolSets, ...tools.map((tool) => tool.set)])) {
    const label = catalog.sets.find(({ id }) => id === set)?.label;
    if (!label) continue; // Conjunto que não existe já tem o aviso próprio.

    if (!allowed.has(set)) above("toolSets", `O conjunto "${label}"`);
    else if (personal.has(set) && !ceiling.personalDataEnabled) {
      above("toolSets", `O conjunto "${label}", que usa dados pessoais,`);
    }
  }
  if (!ceiling.writeEnabled && tools.some((tool) => tool.category === "write")) {
    above("tools", "Criar e editar");
  }
  if (!ceiling.deleteEnabled && tools.some((tool) => tool.category === "delete")) {
    above("tools", "Pedir exclusão");
  }
}

/**
 * As bases citadas: existem, são da organização e servem à audiência. Quem barra de verdade é a rota da
 * busca, a cada chamada; aqui a pessoa descobre antes de publicar.
 */
function checkKnowledge(
  definition: AgentDefinition,
  { bases, catalog }: ValidationContext,
  strict: AgentIssue["level"],
  report: Report,
) {
  for (const id of definition.knowledgeBaseIds) {
    const base = bases.get(id);

    if (!base) {
      report(
        strict,
        "AGENT_KNOWLEDGE_UNAVAILABLE",
        "knowledgeBaseIds",
        "Uma das bases de conhecimento escolhidas não está disponível.",
      );
    } else if (definition.audience === "external" && base.audience !== "external") {
      report(
        "refuse",
        "AGENT_EXTERNAL_RULE",
        "knowledgeBaseIds",
        `A base "${base.name}" é interna e não pode responder a clientes.`,
      );
    }
  }

  const consults = ownTools(definition, catalog).some((tool) => tool.set === KNOWLEDGE_TOOL_SET);
  if (definition.knowledgeBaseIds.length > 0 && !consults) {
    report(
      "warn",
      "AGENT_KNOWLEDGE_UNUSED",
      "knowledgeBaseIds",
      "O agente tem bases escolhidas, mas não a ferramenta que as consulta. Ligue o conjunto Base de conhecimento.",
    );
  }
  if (definition.knowledgeBaseIds.length === 0 && consults) {
    report(
      "warn",
      "AGENT_KNOWLEDGE_EMPTY",
      "knowledgeBaseIds",
      "O agente pode consultar a base de conhecimento, mas nenhuma base foi escolhida: ele não vai encontrar nada.",
    );
  }
}

/** Sub-agentes: existência, ciclo (com o caminho) e profundidade, no grafo como está agora. */
function checkDelegation(
  definition: AgentDefinition,
  context: ValidationContext,
  strict: AgentIssue["level"],
  report: Report,
) {
  const { agents, agent, platform, stage } = context;

  for (const sub of definition.subagents) {
    const target = agents.get(sub.agentId);
    const label = target?.name ?? sub.alias;

    if (sub.agentId === agent.id) continue; // O ciclo abaixo diz o que há de errado.
    if (!target) {
      report(strict, "AGENT_SUBAGENT_UNAVAILABLE", "subagents", `O sub-agente "${label}" não existe.`);
    } else if (target.status !== "published" || !target.definition) {
      report(strict, "AGENT_SUBAGENT_UNAVAILABLE", "subagents", `O sub-agente "${label}" não está publicado.`);
    } else if (target.definition.audience === "external") {
      report(strict, "AGENT_SUBAGENT_UNAVAILABLE", "subagents", `O sub-agente "${label}" fala com clientes e não pode ser chamado.`);
    }
    if (stage === "publish" && !sub.description) {
      report("refuse", "AGENT_INCOMPLETE", "subagents", `Descreva quando delegar para "${label}".`);
    }
  }

  // Agente novo ainda não tem id: ninguém o referencia, e a raiz recebe um nome vazio.
  const root = agent.id ?? "";
  const childrenOf = (id: string) =>
    (id === root ? definition : agents.get(id)?.definition)?.subagents.map((s) => s.agentId) ?? [];
  const nameOf = (id: string) => (id === root ? agent.name : (agents.get(id)?.name ?? "?"));

  // A busca para um nível além do teto: passou disso já é recusa, e o custo fica limitado.
  let cycle: string[] = [];
  let height = 0;
  const walk = (id: string, path: string[]) => {
    for (const child of childrenOf(id)) {
      if (cycle.length) return;
      if (path.includes(child)) {
        cycle = [...path.slice(path.indexOf(child)), child];
        return;
      }
      height = Math.max(height, path.length);
      if (path.length <= platform.maxDepth) walk(child, [...path, child]);
    }
  };
  walk(root, [root]);

  if (cycle.length) {
    report(
      "refuse",
      "AGENT_DELEGATION_CYCLE",
      "subagents",
      `A delegação dá a volta: ${cycle.map(nameOf).join(" → ")}.`,
    );
    return;
  }

  // Na publicação contam também os níveis de quem já chama este agente.
  const above = stage === "publish" && agent.id ? depthAbove(agent.id, agents, platform.maxDepth) : 0;

  if (definition.subagents.length > 0 && height + above > platform.maxDepth) {
    report(
      "refuse",
      "AGENT_DELEGATION_DEPTH",
      "subagents",
      platform.maxDepth === 0
        ? "A delegação está desligada nesta instalação."
        : `A delegação passaria de ${platform.maxDepth} níveis.`,
    );
  }
}

/** Quantos níveis de agentes publicados há acima deste (quem o chama, direta ou indiretamente). */
function depthAbove(agentId: string, agents: AgentGraph, max: number): number {
  const parents = new Map<string, string[]>();

  for (const node of agents.values()) {
    if (node.status !== "published") continue;
    for (const sub of node.definition?.subagents ?? []) {
      parents.set(sub.agentId, [...(parents.get(sub.agentId) ?? []), node.id]);
    }
  }

  const walk = (id: string, seen: Set<string>, level: number): number => {
    let highest = level;

    for (const parent of parents.get(id) ?? []) {
      if (seen.has(parent) || level > max) continue;
      highest = Math.max(highest, walk(parent, new Set([...seen, parent]), level + 1));
    }
    return highest;
  };

  return walk(agentId, new Set([agentId]), 0);
}

/** `audience = external` fecha a definição (A19). A regra das bases está em `checkKnowledge`. */
function checkExternal(
  definition: AgentDefinition,
  { stage }: ValidationContext,
  report: Report,
) {
  const refuse = (field: AgentIssue["field"], message: string) =>
    report("refuse", "AGENT_EXTERNAL_RULE", field, message);

  if (definition.audience !== "external") {
    if (definition.reply) {
      refuse("reply", "A resposta a clientes só existe em agente que fala com clientes.");
    }
    return;
  }

  if (definition.toolSets.some((set) => !EXTERNAL_TOOL_SETS.has(set))) {
    refuse("toolSets", "Agente que fala com clientes só usa a base de conhecimento.");
  }
  if (definition.tools.length > 0) {
    refuse("tools", "Agente que fala com clientes não usa ferramentas avulsas.");
  }
  if (definition.subagents.length > 0) {
    refuse("subagents", "Agente que fala com clientes não tem sub-agentes.");
  }
  if (definition.surfaces.some((surface) => surface !== "trigger") || !definition.surfaces.length) {
    refuse("surfaces", "Agente que fala com clientes roda só por gatilho.");
  }
  if (!definition.reply) {
    refuse("reply", "Preencha a resposta a clientes.");
  } else if (stage === "publish" && !definition.reply.disclosure) {
    report(
      "refuse",
      "AGENT_INCOMPLETE",
      "reply",
      "Escreva a identificação que o cliente recebe na primeira resposta.",
    );
  }
}
