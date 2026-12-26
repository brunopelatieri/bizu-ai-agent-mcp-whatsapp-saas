import { ATTACHMENT_PDF_PAGES_MAX } from "@/lib/ai-chat/limits";
import { TenantRuleError } from "@/lib/tenant/errors";

/** Códigos que só o chat usa. Os da camada de modelo estão em `src/lib/ai/errors.ts`. */

export const THREAD_NOT_FOUND = "Conversa não encontrada.";

export const REQUEST_NOT_FOUND = "Pedido não encontrado.";

export const noticeRequired = () =>
  new TenantRuleError(403, "AI_NOTICE_REQUIRED", "Leia e aceite o aviso antes de conversar.");

export const threadBusy = () =>
  new TenantRuleError(409, "AI_THREAD_BUSY", "Espere a resposta em andamento terminar.");

export const tooManyTurns = () =>
  new TenantRuleError(
    409,
    "AI_THREAD_BUSY",
    "Você já tem outras respostas em andamento. Espere uma terminar.",
  );

export const portalDailyLimit = () =>
  new TenantRuleError(
    429,
    "AI_PORTAL_DAILY_LIMIT",
    "Você chegou ao limite de mensagens de hoje. Volte amanhã.",
  );

export const threadFull = () =>
  new TenantRuleError(409, "AI_THREAD_FULL", "Esta conversa não recebe mais mensagens. Comece outra.");

export const continueLimit = () =>
  new TenantRuleError(409, "AI_CONTINUE_LIMIT", "Escreva uma mensagem para seguir a conversa.");

export const nothingToContinue = () =>
  new TenantRuleError(409, "AI_NOTHING_TO_CONTINUE", "Não há resposta para continuar.");

export const agentLocked = () =>
  new TenantRuleError(400, "AI_AGENT_LOCKED", "O agente só é escolhido ao começar a conversa.");

export const agentUnavailable = () =>
  new TenantRuleError(409, "AI_AGENT_UNAVAILABLE", "O agente desta conversa não está disponível.");

export const attachmentUnsupported = () =>
  new TenantRuleError(
    409,
    "AI_ATTACHMENT_UNSUPPORTED",
    "O modelo desta conversa não recebe este tipo de arquivo. Tire o anexo ou escolha outro modelo.",
  );

export const attachmentQueueFull = () =>
  new TenantRuleError(429, "AI_RATE_LIMITED", "Espere um instante e envie de novo.");

export const attachmentType = () =>
  new TenantRuleError(415, "UNSUPPORTED_FILE_TYPE", "Anexe PNG, JPEG, WebP ou PDF.");

export const attachmentUnreadable = () =>
  new TenantRuleError(
    415,
    "AI_ATTACHMENT_UNREADABLE",
    "Não foi possível abrir este PDF. Arquivo corrompido ou protegido por senha não é aceito.",
  );

export const attachmentPages = () =>
  new TenantRuleError(
    400,
    "AI_ATTACHMENT_PAGES",
    `Os PDFs de uma mensagem podem somar até ${ATTACHMENT_PDF_PAGES_MAX} páginas.`,
  );
