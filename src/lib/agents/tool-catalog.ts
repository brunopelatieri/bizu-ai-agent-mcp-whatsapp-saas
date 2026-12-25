/**
 * O que o cadastro enxerga das ferramentas. O registro (`src/lib/tools/`, fase M2 do MCP) **ainda não
 * existe**: a lista de conjuntos é a da SPEC dele (`docs/specs/mcp/spec-ferramentas.md`), para o teto
 * da organização já poder ser escolhido, e não há ferramenta nenhuma. Por isso um agente com conjunto
 * ou ferramenta salva com aviso e **não publica**: falha fechada, sem alcance que cresça sozinho
 * quando o registro chegar. Quando ele existir, `getToolCatalog` passa a lê-lo, e nada mais muda.
 */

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

const SETS: CatalogToolSet[] = [
  { id: BASE_TOOL_SET, label: "Básico", personalData: false },
  { id: "clientes", label: "Clientes", personalData: true },
  { id: "atendimento", label: "Atendimento", personalData: true },
  { id: "organizacao", label: "Organização", personalData: false },
];

let override: ToolCatalog | undefined;

export function getToolCatalog(): ToolCatalog {
  return override ?? { sets: SETS, tools: [] };
}

/** Só para testes: simula o registro que ainda não existe. `undefined` volta ao real. */
export function setToolCatalogForTests(next: ToolCatalog | undefined) {
  override = next;
}
