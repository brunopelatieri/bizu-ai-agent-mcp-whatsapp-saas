import {
  HISTORY_CONTEXT_SHARE,
  HISTORY_MAX_MESSAGES,
  HISTORY_MAX_TOKENS,
} from "@/lib/ai-chat/limits";
import type { AiMessageRole, AiMessageStatus } from "@/lib/ai/constants";
import { type HistoryMessage, storableParts } from "@/lib/ai/ui-stream";
import { byteLength, tokensFromBytes } from "@/lib/ai/usage";

/** Das mensagens gravadas para as do modelo. Fonte única: `ai_message`, nunca o corpo do pedido (C13). */

export type StoredMessage = {
  role: AiMessageRole;
  parts: unknown[];
  text: string;
  status: AiMessageStatus;
};

type Part = Record<string, unknown> & { type: string };

const OMITTED = {
  resultado_omitido: true,
  dica: "chame a ferramenta de novo se precisar",
} as const;

const NO_OUTCOME = "A chamada foi interrompida antes de terminar. Não se sabe o resultado.";

const isTool = ({ type }: Part) => type === "dynamic-tool" || type.startsWith("tool-");

const SETTLED: ReadonlySet<unknown> = new Set(["output-available", "output-error", "output-denied"]);

/** Os provedores recusam chamada sem resposta: a que ficou sem desfecho recebe um, de erro. */
function settled(part: Part): Part {
  if (!isTool(part) || SETTLED.has(part.state)) return part;

  const { approval: _approval, output: _output, preliminary: _preliminary, ...call } = part;
  return { ...call, input: part.input ?? {}, state: "output-error", errorText: NO_OUTCOME };
}

const withoutOldResult = (part: Part): Part =>
  isTool(part) && part.state === "output-available" ? { ...part, output: OMITTED } : part;

/**
 * As últimas mensagens que cabem em 40, em 60% da janela do modelo e em 48.000 tokens, cortadas de trás
 * para a frente. O histórico é reenviado a cada passo: sem o teto fixo, um modelo de janela grande
 * deixaria um turno custar várias vezes o teto do dia. O último turno entra sempre, inteiro.
 */
export function buildHistory(
  rows: readonly StoredMessage[],
  { contextTokens }: { contextTokens: number },
): HistoryMessage[] {
  const usable = rows.filter(({ status, text }) => !(status === "error" && !text.trim()));
  const questions = usable.flatMap(({ role }, index) => (role === "user" ? [index] : []));
  const lastQuestion = questions.at(-1) ?? 0;
  // Só os resultados do turno atual e do anterior vão inteiros.
  const previousQuestion = questions.at(-2) ?? 0;
  const messages = usable.map(({ role, parts }, index): HistoryMessage => {
    const kept = (storableParts(parts) as Part[]).map(settled);
    return { role, parts: index < previousQuestion ? kept.map(withoutOldResult) : kept };
  });

  const room = Math.min(contextTokens * HISTORY_CONTEXT_SHARE, HISTORY_MAX_TOKENS);
  let start = messages.length;
  let used = 0;

  while (start > 0 && messages.length - start < HISTORY_MAX_MESSAGES) {
    used += tokensFromBytes(byteLength(messages[start - 1]?.parts));
    if (used > room && start <= lastQuestion) break;
    start -= 1;
  }

  const window = messages.slice(start);
  // Conversa que começa pelo assistente é recusada por parte dos provedores.
  const firstQuestion = window.findIndex(({ role }) => role === "user");

  return window.slice(Math.max(0, firstQuestion)).filter(({ parts }) => parts.length > 0);
}
