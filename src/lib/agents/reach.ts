import type { AgentStatus } from "@/lib/agents/limits";
import type { CatalogTool, ToolCatalog } from "@/lib/agents/tool-catalog";
import type { AgentDefinition } from "@/lib/schemas/agent";

/**
 * Alcance efetivo (`spec-agente.md`): as ferramentas da definição e as **de leitura** de toda a
 * árvore de sub-agentes, nas versões ativas. Escrita de sub-agente não entra: ele nunca grava (A39).
 * O teto da organização não é aplicado aqui; ele vale na execução e aparece como aviso.
 */

/** Um agente da organização como está valendo: a definição é a da versão ativa. */
export type AgentNode = {
  id: string;
  name: string;
  status: AgentStatus;
  definition: AgentDefinition | null;
};

export type AgentGraph = ReadonlyMap<string, AgentNode>;

/** As ferramentas que a própria definição pede: conjuntos e avulsas, menos as excluídas. */
export function ownTools(definition: AgentDefinition, catalog: ToolCatalog): CatalogTool[] {
  const sets = new Set(definition.toolSets);
  const extra = new Set(definition.tools);
  const excluded = new Set(definition.excludeTools);

  return catalog.tools.filter(
    (tool) => (sets.has(tool.set) || extra.has(tool.name)) && !excluded.has(tool.name),
  );
}

export function computeReach(
  definition: AgentDefinition,
  { catalog, agents, agentId }: { catalog: ToolCatalog; agents: AgentGraph; agentId: string | null },
): CatalogTool[] {
  const found = new Map(ownTools(definition, catalog).map((tool) => [tool.name, tool]));
  const visited = new Set(agentId ? [agentId] : []);
  const pending = definition.subagents.map((sub) => sub.agentId);

  for (let id = pending.pop(); id; id = pending.pop()) {
    if (visited.has(id)) continue;
    visited.add(id);

    const child = agents.get(id)?.definition;
    if (!child) continue;

    for (const tool of ownTools(child, catalog)) {
      if (tool.category === "read") found.set(tool.name, tool);
    }
    pending.push(...child.subagents.map((sub) => sub.agentId));
  }

  return [...found.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
}
