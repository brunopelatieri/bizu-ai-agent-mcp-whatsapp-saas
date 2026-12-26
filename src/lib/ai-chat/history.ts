import { decisionOf, hasDecision, isToolPart, type ToolPart, toolNameOf } from "@/lib/ai-chat/decision-parts";
import {
  ATTACHMENT_IMAGE_TOKENS,
  ATTACHMENT_PDF_PAGE_TOKENS,
  ATTACHMENT_PDF_PAGES_MAX,
  HISTORY_CONTEXT_SHARE,
  HISTORY_MAX_MESSAGES,
  HISTORY_MAX_TOKENS,
} from "@/lib/ai-chat/limits";
import type { AiMessageRole, AiMessageStatus } from "@/lib/ai/constants";
import { type HistoryMessage, storableParts } from "@/lib/ai/ui-stream";
import { byteLength, tokensFromBytes } from "@/lib/ai/usage";
import { type AiFilePart, attachmentCapability, isFilePart } from "@/lib/schemas/ai-chat";

/** Das mensagens gravadas para as do modelo. Fonte única: `ai_message`, nunca o corpo do pedido (C13). */

export type StoredMessage = {
  role: AiMessageRole;
  parts: unknown[];
  text: string;
  status: AiMessageStatus;
};

type Part = ToolPart;

const OMITTED = {
  resultado_omitido: true,
  dica: "chame a ferramenta de novo se precisar",
} as const;

/** Sem a dica de chamar de novo: a ferramenta não existe mais neste turno. */
const NO_LONGER_ALLOWED = {
  resultado_omitido: true,
  motivo: "a pessoa não tem mais acesso a esta consulta",
} as const;

const NO_OUTCOME = "A chamada foi interrompida antes de terminar. Não se sabe o resultado.";

const isTool = isToolPart;

const SETTLED: ReadonlySet<unknown> = new Set(["output-available", "output-error", "output-denied"]);

/** O registro é de quem o vê agora: uma conversa muda de atendente entre uma pergunta e outra. */
const MAY_HAVE_CHANGED = {
  resultado_omitido: true,
  motivo: "o atendimento pode ter mudado desde então",
  dica: "chame a ferramenta de novo se precisar",
} as const;

/** O que a pessoa decidiu não envelhece nem se repete: fica o que aconteceu, sem o que a ferramenta leu. */
function decided(part: Part, output: object | null): Part {
  const decision = decisionOf(part);
  if (!decision || !output) return part;
  const feito = { executed: "sim", unknown: "não se sabe" }[decision.status as string] ?? "não";
  return withResult(part, {
    alteracao_feita: feito,
    ...(decision.code && { codigo: decision.code }),
    aviso: "a pessoa já decidiu este pedido: não o repita sem ela pedir",
  });
}

/** Os provedores recusam chamada sem resposta: a que ficou sem desfecho recebe um, de erro. */
function settled(part: Part): Part {
  if (!isTool(part) || SETTLED.has(part.state)) return part;

  const { approval: _approval, output: _output, preliminary: _preliminary, ...call } = part;
  return { ...call, input: part.input ?? {}, state: "output-error", errorText: NO_OUTCOME };
}

const withResult = (part: Part, output: object): Part =>
  isTool(part) && part.state === "output-available" ? { ...part, output } : part;

export const attachmentTokens = ({ mediaType, pages }: AiFilePart) =>
  mediaType === "application/pdf"
    ? ATTACHMENT_PDF_PAGE_TOKENS * (pages ?? ATTACHMENT_PDF_PAGES_MAX)
    : ATTACHMENT_IMAGE_TOKENS;

/** O lugar do anexo que não vai de novo: o modelo sabe que existiu, e o que era. */
export const omittedAttachment = ({ filename, mediaType }: AiFilePart) => ({
  type: "text",
  text: `[anexo não reenviado: ${JSON.stringify(filename)} (${mediaType})]`,
});

const filesCost = (parts: unknown[]) =>
  parts.filter(isFilePart).reduce((total, part) => total + attachmentTokens(part), 0);

const costOf = (parts: unknown[]) =>
  tokensFromBytes(byteLength(parts.filter((part) => !isFilePart(part)))) + filesCost(parts);

const withoutFiles = (parts: unknown[]) =>
  parts.map((part) => (isFilePart(part) ? omittedAttachment(part) : part));

/**
 * As últimas mensagens que cabem em 40, em 60% da janela do modelo e em 48.000 tokens, cortadas de trás
 * para a frente. O histórico é reenviado a cada passo: sem o teto fixo, um modelo de janela grande
 * deixaria um turno custar várias vezes o teto do dia. O último turno entra sempre, inteiro.
 *
 * O resultado de uma ferramenta que a pessoa não alcança **neste** turno (`tools`) não vai de novo: a
 * permissão, a área ou o interruptor de dados pessoais pode ter caído depois da consulta. O texto que o
 * assistente escreveu com ele fica.
 *
 * O do atendimento (`mayChange`) só vale na pergunta em que foi lido: a conversa pode ter passado para outra
 * pessoa, e quem confere isso é a rota, na chamada nova.
 *
 * Os anexos ficam como referência (`loadAttachments` busca os bytes) no turno atual e no anterior, se o
 * modelo os recebe; no resto viram marcador. Os do turno atual saem da janela do modelo antes do
 * histórico; os do anterior só vão se couberem, para não empurrarem a conversa para fora.
 */
export function buildHistory(
  rows: readonly StoredMessage[],
  {
    contextTokens,
    capabilities = ["tools"],
    tools = [],
    mayChange = [],
  }: {
    contextTokens: number;
    capabilities?: readonly string[];
    tools?: readonly string[];
    mayChange?: readonly string[];
  },
): HistoryMessage[] {
  // Resposta que falhou depois de uma decisão fica: sem ela, o modelo não saberia o que já foi feito.
  const usable = rows.filter(
    ({ status, text, parts }) => !(status === "error" && !text.trim() && !hasDecision(parts)),
  );
  const questions = usable.flatMap(({ role }, index) => (role === "user" ? [index] : []));
  const lastQuestion = questions.at(-1) ?? 0;
  // Só os resultados do turno atual e do anterior vão inteiros.
  const previousQuestion = questions.at(-2) ?? 0;
  const omission = (name: string, index: number) => {
    if (!tools.includes(name)) return NO_LONGER_ALLOWED;
    if (index < previousQuestion) return OMITTED;
    return index < lastQuestion && mayChange.includes(name) ? MAY_HAVE_CHANGED : null;
  };
  const messages = usable.map(({ role, parts }, index): HistoryMessage => {
    // Modelo sem ferramentas: há provedor que recusa a conversa com chamadas e sem a lista delas.
    const kept = (storableParts(parts) as Part[])
      .filter((part) => !isTool(part) || capabilities.includes("tools"))
      .map(settled)
      .map((part) => {
        if (!isTool(part)) return part;
        const omitted = omission(toolNameOf(part), index);
        // Sem o acesso, nem os argumentos: os de uma escrita são o cadastro inteiro de alguém.
        const sent = omitted === NO_LONGER_ALLOWED && "input" in part ? { ...part, input: {} } : part;
        if (decisionOf(sent)) return decided(sent, omitted);
        return omitted ? withResult(sent, omitted) : sent;
      });
    const files = (role === "user" ? parts.filter(isFilePart) : []).map((part) =>
      index >= previousQuestion && capabilities.includes(attachmentCapability(part.mediaType))
        ? part
        : omittedAttachment(part),
    );
    return {
      role,
      parts: [...files, ...kept],
    };
  });

  const current = filesCost(messages[lastQuestion]?.parts ?? []);
  const room = Math.min(contextTokens * HISTORY_CONTEXT_SHARE - current, HISTORY_MAX_TOKENS);
  let start = messages.length;
  let used = 0;

  while (start > 0 && messages.length - start < HISTORY_MAX_MESSAGES) {
    const index = start - 1;
    const message = messages[index] as HistoryMessage;
    if (index < lastQuestion && used + costOf(message.parts) > room) {
      message.parts = withoutFiles(message.parts);
    }
    // O anexo da pergunta atual já saiu de `room`: aqui conta só o texto dela.
    used += costOf(message.parts) - (index === lastQuestion ? current : 0);
    if (used > room && start <= lastQuestion) break;
    start -= 1;
  }

  const window = messages.slice(start);
  // Conversa que começa pelo assistente é recusada por parte dos provedores.
  const firstQuestion = window.findIndex(({ role }) => role === "user");

  return window
    .slice(Math.max(0, firstQuestion))
    .filter(({ parts }) => (parts as Part[]).some(({ type }) => type !== "step-start"));
}
