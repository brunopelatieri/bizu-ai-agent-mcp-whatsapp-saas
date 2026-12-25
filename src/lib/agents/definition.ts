import { createHash } from "node:crypto";
import { type AgentDefinition, agentDefinitionSchema } from "@/lib/schemas/agent";

/**
 * A definição de um agente: o formato está em `src/lib/schemas/agent.ts` (a tela usa o mesmo), e
 * aqui ficam o ponto de partida, o retrato (`definitionHash`) e a comparação entre versões.
 */

export { type AgentDefinition, agentDefinitionSchema };

export function emptyDefinition(): AgentDefinition {
  return {
    instructions: "",
    model: null,
    params: {},
    toolSets: [],
    tools: [],
    excludeTools: [],
    knowledgeBaseIds: [],
    subagents: [],
    limits: { maxSteps: 8, budgetMicroUsd: null, timeoutS: null },
    surfaces: ["chat"],
    audience: "internal",
    subject: null,
    input: null,
    reply: null,
  };
}

/** JSON com as chaves em ordem: a mesma definição dá sempre o mesmo texto. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item ?? null)).join(",")}]`;

  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);

    return `{${entries.join(",")}}`;
  }

  return JSON.stringify(value);
}

export function definitionHash(definition: AgentDefinition): string {
  return createHash("sha256").update(canonicalJson(definition)).digest("hex");
}

/** Campos da definição que mudaram. Sem versão anterior, todos os que não estão vazios. */
export function changedFields(
  previous: AgentDefinition | null,
  next: AgentDefinition,
): Array<keyof AgentDefinition> {
  const base = previous ?? emptyDefinition();

  return (Object.keys(next) as Array<keyof AgentDefinition>).filter(
    (field) => canonicalJson(base[field]) !== canonicalJson(next[field]),
  );
}
