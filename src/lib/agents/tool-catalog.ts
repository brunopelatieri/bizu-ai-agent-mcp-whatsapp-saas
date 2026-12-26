import { getEnv } from "@/lib/env";
import { TOOLS } from "@/lib/tools/catalog";
import { isPersonal, offeredSets } from "@/lib/tools/ceiling";
import type { ToolSet } from "@/lib/tools/sets";
import type { DefinedTool } from "@/lib/tools/types";

/**
 * O que o cadastro e a execução enxergam das ferramentas: o núcleo (`src/lib/tools/`), só o que é de
 * organização. Área de módulo desligado some daqui, também do que já estava gravado.
 */

/** Configurar não existe para agente (A37): ferramenta `configure` nem aparece. */
export type ToolCategory = "read" | "write" | "delete";

export type CatalogToolSet = {
  id: string;
  label: string;
  /** Leva dado pessoal de clientes ao provedor: exige o interruptor do owner. */
  personalData: boolean;
};

export type CatalogTool = {
  name: string;
  set: string;
  category: ToolCategory;
  title: string;
};

export type ToolCatalog = { sets: CatalogToolSet[]; tools: CatalogTool[] };

/** Sempre ligado no teto da organização. */
export const BASE_TOOL_SET = "basico";
export const KNOWLEDGE_TOOL_SET = "conhecimento";

const AGENT_SETS = {
  basico: "Básico",
  clientes: "Clientes",
  atendimento: "Atendimento",
  organizacao: "Organização",
  conhecimento: "Base de conhecimento",
} as const satisfies Partial<Record<ToolSet, string>>;
export type AgentToolSet = keyof typeof AGENT_SETS;

let override: { catalog?: ToolCatalog; tools?: readonly DefinedTool[] } = {};

/** As áreas que este servidor oferece aos agentes. */
export const agentSets = (): AgentToolSet[] =>
  offeredSets(Object.keys(AGENT_SETS) as AgentToolSet[], {
    conhecimento: getEnv().KNOWLEDGE_ENABLED,
  });

/** As ferramentas do núcleo que um agente pode receber. */
export const agentTools = (): readonly DefinedTool[] => {
  const sets: readonly string[] = agentSets();

  return (override.tools ?? TOOLS).filter(
    (tool) => tool.scope === "tenant" && tool.category !== "configure" && sets.includes(tool.set),
  );
};

export function getToolCatalog(): ToolCatalog {
  return (
    override.catalog ?? {
      sets: agentSets().map((id) => ({
        id,
        label: AGENT_SETS[id],
        personalData: isPersonal(id),
      })),
      tools: agentTools().map(({ name, set, category, title }) => ({
        name,
        set,
        category: category as ToolCategory,
        title,
      })),
    }
  );
}

/** Só para testes: troca o que o cadastro vê. `undefined` volta ao real. */
export function setToolCatalogForTests(next: ToolCatalog | undefined) {
  override = { ...override, catalog: next };
}

/** Só para testes: troca as ferramentas do núcleo (o catálogo real ainda só consulta). */
export function setAgentToolsForTests(next: readonly DefinedTool[] | undefined) {
  override = { ...override, tools: next };
}
