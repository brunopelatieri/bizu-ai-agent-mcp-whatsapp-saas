/**
 * Situações de um agente. Fica no núcleo, fora de `src/lib/agents/`: o schema do banco existe com o
 * módulo de agentes ligado, desligado ou apagado.
 */
export const agentStatuses = ["draft", "published", "archived"] as const;
export type AgentStatus = (typeof agentStatuses)[number];
