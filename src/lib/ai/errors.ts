import type { ContentfulStatusCode } from "hono/utils/http-status";
import { TenantRuleError } from "@/lib/tenant/errors";

/**
 * Tabela única de erros da IA. O texto do provedor **nunca** segue adiante, nem para o log: a
 * mensagem do OpenRouter traz o corpo bruto do fornecedor, a da OpenAI traz parte da chave, e o erro
 * do AI SDK carrega o pedido inteiro (instruções, conversa e dados de clientes). Quem classifica lê o
 * erro e devolve só um destes códigos.
 */
const ERRORS = {
  AI_DISABLED: [403, "O assistente não está ligado nesta organização."],
  AI_NO_MODEL: [503, "A IA ainda não foi configurada."],
  AI_NO_KEY: [503, "A IA ainda não foi configurada."],
  AI_KEY_INVALID: [502, "A chave de IA da organização foi recusada. Avise o responsável."],
  AI_NO_CREDIT: [502, "O provedor de IA está sem crédito."],
  PLAN_LIMIT_REACHED: [403, "As mensagens do mês acabaram. Mude de plano para continuar."],
  AI_BUDGET_REACHED: [429, "O assistente volta amanhã."],
  AI_RATE_LIMITED: [429, "Espere um instante."],
  AI_PROVIDER_UNAVAILABLE: [502, "A IA está indisponível agora. Tente de novo."],
  AI_CONTEXT_TOO_LONG: [413, "Esta conversa ficou longa demais. Comece outra."],
  AI_REFUSED: [422, "O modelo não respondeu a esse pedido."],
  AI_TIMEOUT: [504, "A resposta demorou demais e foi interrompida."],
  AI_INTERRUPTED: [500, "A resposta foi interrompida."],
  AI_ERROR: [500, "Algo deu errado."],
} as const satisfies Record<string, readonly [ContentfulStatusCode, string]>;

export type AiErrorCode = keyof typeof ERRORS;

export const aiErrorCodes = Object.keys(ERRORS) as AiErrorCode[];

const TURN_BUDGET_MESSAGE = "Esta resposta ficou longa demais e foi interrompida.";

/**
 * Erro estável da camada de modelo. É um `TenantRuleError`: as rotas o devolvem por
 * `handleTenantError` como `{ error, code }`. `beforeFirstChunk` diz se algo já tinha saído do modelo.
 */
export class AiError extends TenantRuleError {
  readonly aiCode: AiErrorCode;
  readonly beforeFirstChunk: boolean;

  constructor(code: AiErrorCode, { beforeFirstChunk = true }: { beforeFirstChunk?: boolean } = {}) {
    const [status, message] = ERRORS[code];
    super(
      status,
      code,
      code === "AI_BUDGET_REACHED" && !beforeFirstChunk ? TURN_BUDGET_MESSAGE : message,
    );
    this.name = "AiError";
    this.aiCode = code;
    this.beforeFirstChunk = beforeFirstChunk;
  }
}

/**
 * A falha devolve a vaga do mês? Só a do provedor ou do Bizu **antes do primeiro pedaço**. Parada
 * pela pessoa, tempo limite e falha depois do primeiro pedaço contam: já houve custo de entrada.
 */
export function releasesMessage(failure: unknown) {
  if (!(failure instanceof AiError)) return true;

  return failure.beforeFirstChunk && failure.aiCode !== "AI_TIMEOUT";
}

/** O que dá para ler de um erro de provedor sem tocar no corpo do pedido. */
export type ProviderFailure = {
  status: number | null;
  /** Só para comparar com padrões. **Nunca** registre nem devolva: pode trazer chave e conversa. */
  text: string;
};

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : null;

const TEXT_LIMIT = 8_000;

/**
 * Lê status e texto de um `APICallError`, do `RetryError` que o embrulha ou do objeto solto que chega
 * como pedaço de erro dentro de uma resposta 200 já aberta.
 */
export function readFailure(error: unknown): ProviderFailure {
  const outer = asRecord(error);
  const source = asRecord(outer?.lastError) ?? outer;

  if (!source) return { status: null, text: typeof error === "string" ? error : "" };

  const nested = asRecord(source.error);
  const status = [source.statusCode, source.status, source.code, nested?.status, nested?.code]
    .map((value) => (typeof value === "string" ? Number(value) : value))
    .find(
      (value): value is number =>
        typeof value === "number" && Number.isInteger(value) && value >= 400 && value <= 599,
    );
  const text = [
    source.name,
    source.type,
    source.code,
    source.message,
    source.responseBody,
    nested?.type,
    nested?.code,
    nested?.status,
    nested?.message,
  ]
    .filter((value) => typeof value === "string")
    .map((value) => (value as string).slice(0, TEXT_LIMIT))
    .join("\n");

  return { status: status ?? null, text };
}

const NO_CREDIT = /insufficient_quota|insufficient credits|credit balance is too low|limit_source/i;
const TOO_LONG =
  /context_length_exceeded|maximum context length|context window|prompt is too long|input token count|too many tokens|exceeds the maximum number of tokens|request_too_large/i;
const REFUSED = /content_filter|content_policy|flagged_input|moderation|safety system/i;
const UNAVAILABLE =
  /overloaded|server_error|rate_limit|resource_exhausted|unavailable|api_error|timeout|timed out|fetch failed|network|econn|enotfound|socket|terminated|no output generated/i;

/**
 * Régua comum dos provedores. Só `AI_PROVIDER_UNAVAILABLE` ganha nova tentativa e reserva: 400, 401,
 * 402 e 403 não melhoram trocando de modelo. 403 nunca é chave recusada (pode ser conteúdo, permissão
 * ou região).
 */
export function classifyFailure(error: unknown): AiErrorCode {
  const { status, text } = readFailure(error);

  // Crédito antes do 429: cota paga esgotada também chega como 429, e repetir não resolve.
  if (status === 402 || (status !== null && NO_CREDIT.test(text))) return "AI_NO_CREDIT";
  if (status === 401) return "AI_KEY_INVALID";
  if (status === 408 || status === 429 || (status !== null && status >= 500)) {
    return "AI_PROVIDER_UNAVAILABLE";
  }
  if (status === 413 || TOO_LONG.test(text)) return "AI_CONTEXT_TOO_LONG";
  if (REFUSED.test(text)) return "AI_REFUSED";
  if (status === null && UNAVAILABLE.test(text)) return "AI_PROVIDER_UNAVAILABLE";

  return "AI_ERROR";
}
