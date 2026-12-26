import { TenantRuleError } from "@/lib/tenant/errors";

/**
 * O que é da organização com a plataforma (chave, plano, crédito, tetos) não é assunto do cliente dela:
 * vira um código só, no pedido, no stream e na mensagem lida depois. O motivo segue em `ai_usage`.
 */
const INTERNAL = new Set([
  "AI_BUDGET_REACHED",
  "AI_DISABLED",
  "AI_KEY_INVALID",
  "AI_NO_CREDIT",
  "AI_NO_KEY",
  "AI_NO_MODEL",
  "PLAN_LIMIT_REACHED",
]);

const UNAVAILABLE = "AI_PORTAL_UNAVAILABLE";

export const portalErrorCode = (code: string | null) =>
  code !== null && INTERNAL.has(code) ? UNAVAILABLE : code;

export const portalError = <E>(error: E) =>
  error instanceof TenantRuleError && INTERNAL.has(error.code)
    ? new TenantRuleError(503, UNAVAILABLE, "O assistente não está disponível agora.")
    : error;
