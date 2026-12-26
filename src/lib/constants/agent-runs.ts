/**
 * Listas fechadas do registro de execução dos agentes. Ficam no núcleo, fora de `src/lib/agents/`: as
 * tabelas e a LGPD existem com o módulo ligado, desligado ou apagado. Sem dependência de servidor.
 */

export const agentRunModes = ["playground", "chat", "action", "trigger", "eval"] as const;
export type AgentRunMode = (typeof agentRunModes)[number];

export const agentRunStatuses = [
  "queued",
  "running",
  "waiting_decision",
  "succeeded",
  "failed",
  "cancelled",
  "timeout",
  "budget",
  "interrupted",
  "expired",
  "handed_off",
] as const;
export type AgentRunStatus = (typeof agentRunStatuses)[number];

/** Execução que ainda pode mudar. O conteúdo dela não é apagado por pedido nem por prazo. */
export const openAgentRunStatuses = ["queued", "running", "waiting_decision"] as const;

export const agentStepKinds = ["model", "tool", "subagent", "decision", "delivery"] as const;
export type AgentStepKind = (typeof agentStepKinds)[number];

export const agentStepStatuses = [
  "ok",
  "refused",
  "error",
  "simulated",
  "pending",
  "unknown",
] as const;
export type AgentStepStatus = (typeof agentStepStatuses)[number];
