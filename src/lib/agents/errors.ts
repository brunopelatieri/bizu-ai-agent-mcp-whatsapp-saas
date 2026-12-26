import type { ContentfulStatusCode } from "hono/utils/http-status";
import type { AgentRunStatus } from "@/lib/constants/agent-runs";
import { AiError } from "@/lib/ai/errors";
import { TenantRuleError } from "@/lib/tenant/errors";

/**
 * Códigos estáveis da execução (`spec-execucao.md`, "Erros"). Os mesmos valem na resposta HTTP, dentro do
 * stream e em `agent_run.outcome_code`. Nenhuma mensagem traz conteúdo da execução.
 */
const ERRORS = {
  AGENT_NOT_PUBLISHED: [409, "failed", "Este agente ainda não foi publicado."],
  AGENT_SURFACE_NOT_ALLOWED: [409, "failed", "Este agente não roda aqui, ou foi arquivado."],
  AGENT_BUSY: [409, "failed", "Você já tem dois testes em andamento. Espere um terminar ou pare um deles."],
  AGENT_PLATFORM_DISABLED: [503, "failed", "Os agentes estão desligados em toda a plataforma no momento."],
  AGENTS_DISABLED: [403, "failed", "Os agentes estão desligados nesta organização."],
  FEATURE_NOT_IN_PLAN: [403, "failed", "Seu plano não inclui agentes."],
  PLAN_LIMIT_REACHED: [403, "failed", "As execuções de agentes do mês acabaram. Mude de plano para continuar."],
  TENANT_SUSPENDED: [403, "failed", "A organização está suspensa."],
  TENANT_READ_ONLY: [403, "failed", "A organização está em somente leitura."],
  AGENT_ACCESS_LOST: [403, "failed", "O seu acesso mudou durante a execução, e ela foi encerrada."],
  AGENT_CHECK_FAILED: [503, "failed", "Não foi possível conferir o acesso, e a execução foi encerrada."],
  AGENT_BUDGET_REACHED: [429, "budget", "A execução chegou ao limite de custo."],
  AGENT_MONTHLY_BUDGET_REACHED: [429, "budget", "A organização chegou ao limite de gasto do mês com agentes."],
  AGENT_TIMEOUT: [504, "timeout", "A execução passou do tempo limite."],
  AGENT_STOPPED: [409, "cancelled", "A execução foi parada."],
  AGENT_INTERRUPTED: [500, "interrupted", "A execução foi interrompida."],
  AGENT_EMPTY_ANSWER: [502, "failed", "O modelo terminou sem escrever uma resposta."],
  AGENT_RECORD_FAILED: [500, "failed", "Não foi possível registrar a execução, e ela foi encerrada."],
  AGENT_REAL_NOT_AVAILABLE: [400, "failed", "O teste ainda só simula: o modo real não está disponível."],
  AGENT_RUN_OPEN: [409, "failed", "A execução ainda está em andamento. Espere terminar ou pare antes de apagar."],
} as const satisfies Record<string, readonly [ContentfulStatusCode, AgentRunStatus, string]>;

export type AgentErrorCode = keyof typeof ERRORS;

export const agentError = (code: AgentErrorCode) =>
  new TenantRuleError(ERRORS[code][0], code, ERRORS[code][2]);

/** A causa que para a árvore. O que não é código daqui não prova acesso nenhum: falha fechada. */
export const stopCauseOf = (error: unknown): AgentErrorCode =>
  error instanceof TenantRuleError && Object.hasOwn(ERRORS, error.code)
    ? (error.code as AgentErrorCode)
    : "AGENT_CHECK_FAILED";

export type RunFailure = { status: AgentRunStatus; code: string; message: string };

export const failureOf = (code: AgentErrorCode): RunFailure => ({
  status: ERRORS[code][1],
  code,
  message: ERRORS[code][2],
});

/** De um erro da camada de modelo, ou de qualquer outro, ao que o registro guarda. */
export function failureFrom(error: unknown): RunFailure {
  if (!(error instanceof TenantRuleError)) return failureFrom(new AiError("AI_ERROR"));
  if (Object.hasOwn(ERRORS, error.code)) return failureOf(error.code as AgentErrorCode);
  if (error.code === "AI_TIMEOUT") return failureOf("AGENT_TIMEOUT");

  return {
    status: error.code === "AI_BUDGET_REACHED" ? "budget" : "failed",
    code: error.code,
    message: error.message,
  };
}
