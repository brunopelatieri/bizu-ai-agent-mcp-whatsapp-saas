/**
 * Listas e tamanho de um exemplo de agente (`docs/specs/agentes/spec-ajuste.md`), sem dependência de
 * servidor: o schema do Drizzle, o contrato Zod e a tela importam daqui. É do núcleo: a tabela existe
 * com o módulo `agent_tuning` ou sem ele.
 */

export const agentExampleStatuses = ["draft", "approved", "archived"] as const;
export type AgentExampleStatus = (typeof agentExampleStatuses)[number];

export const agentExampleSources = ["manual", "playground", "run", "import"] as const;
export type AgentExampleSource = (typeof agentExampleSources)[number];

/** Caracteres da entrada e da resposta ideal, cada uma. */
export const AGENT_EXAMPLE_TEXT = 2_000;
