import { labels, toolArgumentLabels, toolErrorLabels } from "@/components/ai-chat/labels";
import type { ToolCardProps } from "@/components/ai/tool-card";
import type { AiDecision } from "@/lib/schemas/ai-chat";

/** Um pedido de alteração. Tudo aqui é texto puro: pode ter vindo de terceiros. */
export type DecisionView = {
  id: string;
  title: string;
  lines: string[];
  state: "pending" | AiDecision["status"];
  /** O desfecho. Vazio: ainda espera a pessoa. */
  note: string | null;
  link: { href: string; label: string } | null;
  expiresAt: number | null;
};

/** As partes de uma resposta, na ordem em que aconteceram: texto, ferramentas e pedidos. */
export type ViewBlock =
  | { type: "text"; key: string; text: string }
  | { type: "tool"; key: string; card: ToolCardProps }
  | { type: "decision"; key: string; card: DecisionView };

type Part = {
  type?: string;
  text?: string;
  title?: unknown;
  state?: string;
  input?: unknown;
  output?: unknown;
  decision?: AiDecision;
};

const VALUE_MAX = 200;

const isTool = ({ type }: Part) => type === "dynamic-tool" || Boolean(type?.startsWith("tool-"));

const scalar = (value: unknown) =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

function legible(value: unknown): string | null {
  const list = Array.isArray(value) ? value : [value];
  if (list.length === 0 || !list.every(scalar)) return null;

  const text = list
    .map((item) => (typeof item === "boolean" ? (item ? labels.yes : labels.no) : String(item)))
    .join(", ");
  return text.length > VALUE_MAX ? `${text.slice(0, VALUE_MAX)}…` : text;
}

const detailsOf = (input: unknown): ToolCardProps["details"] =>
  typeof input === "object" && input !== null
    ? Object.entries(input).flatMap(([key, item]) => {
        const value = legible(item);
        return value ? [{ label: toolArgumentLabels[key] ?? key.replaceAll("_", " "), value }] : [];
      })
    : [];

export type ViewSource = {
  href: string;
  title: string;
  /** Os números que a resposta cita (`[1]`). Vazio com mais de uma busca: cada uma conta do 1. */
  numbers: number[];
  pages: number[];
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Excerpt = {
  numero?: unknown;
  fonte?: { documento_id?: unknown; documento?: unknown; base_id?: unknown; pagina?: unknown };
};

function excerptsOf({ state, output }: Part): Excerpt[] {
  if (state !== "output-available" || typeof output !== "string") return [];
  try {
    const found = (JSON.parse(output) as { third_party_content?: { trechos?: unknown } } | null)
      ?.third_party_content?.trechos;
    return Array.isArray(found) ? (found as Excerpt[]) : [];
  } catch {
    return [];
  }
}

/**
 * De onde saíram os trechos lidos nesta resposta. Vem do resultado das ferramentas, nunca do texto do
 * modelo, e o endereço é montado aqui: o nome do documento é texto de terceiros.
 */
export function sourcesOf(parts: unknown[]): ViewSource[] {
  const searches = (parts as Part[])
    .filter(isTool)
    .map(excerptsOf)
    .filter((found) => found.length > 0);
  const sources = new Map<string, ViewSource>();

  for (const { numero, fonte } of searches.flat()) {
    const { documento_id: id, base_id: base, documento, pagina } = fonte ?? {};
    if (typeof id !== "string" || typeof base !== "string" || !UUID.test(id) || !UUID.test(base)) continue;

    const source = sources.get(id) ?? {
      href: `/app/conhecimento/${base}/${id}`,
      title: typeof documento === "string" && documento ? documento : labels.sourceUntitled,
      numbers: [],
      pages: [],
    };
    if (searches.length === 1 && typeof numero === "number") source.numbers.push(numero);
    if (typeof pagina === "number" && !source.pages.includes(pagina)) source.pages.push(pagina);
    sources.set(id, source);
  }
  return [...sources.values()];
}

/** O código de um desfecho que não deu certo. O texto do servidor é para o modelo: aqui vale o do código. */
function failureCode(output: unknown): string | null {
  if (typeof output !== "string") return null;
  try {
    const { codigo, mensagem } = JSON.parse(output) as { codigo?: unknown; mensagem?: unknown };
    return typeof codigo === "string" && typeof mensagem === "string" ? codigo : null;
  } catch {
    // Resultado longo, cortado na gravação: só o que deu certo passa do tamanho.
    return null;
  }
}

const RECORD_PAGES = { customer: "/app/clientes/", conversation: "/app/atendimento/" };

function linkOf(record: AiDecision["record"]): DecisionView["link"] {
  if (!record || !UUID.test(record.id)) return null;
  return { href: `${RECORD_PAGES[record.kind]}${record.id}`, label: labels.decisionRecord[record.kind] };
}

const DECISION_NOTES: Record<AiDecision["status"], (code: string | null) => string> = {
  executed: () => labels.decisionDone,
  refused: () => labels.decisionRefused,
  expired: () => labels.decisionExpired,
  unknown: () => labels.decisionUnknown,
  failed: (code) =>
    code === "confirmacao_invalida"
      ? labels.decisionChanged
      : labels.decisionFailed(toolErrorLabels[code ?? ""] ?? labels.decisionError),
};

/** O pedido desta parte, decidido ou esperando. Só "feito" com o registro executado. */
function decisionOf({ state, output, decision }: Part): DecisionView | null {
  if (decision) {
    const { id, title, lines, status, code, record } = decision;
    return {
      id,
      title: title || labels.decisionHidden,
      lines,
      state: status,
      note: DECISION_NOTES[status](code),
      link: linkOf(record),
      expiresAt: null,
    };
  }
  if (state !== "output-available" || typeof output !== "string") return null;
  try {
    const { codigo, confirmacao_id, resumo, vence_em } = JSON.parse(output) as {
      codigo?: unknown;
      confirmacao_id?: unknown;
      resumo?: { titulo?: unknown; linhas?: unknown };
      vence_em?: unknown;
    };
    if (codigo !== "confirmacao_pendente" || typeof confirmacao_id !== "string") return null;
    const expiresAt = Date.parse(String(vence_em));
    return {
      id: confirmacao_id,
      title: String(resumo?.titulo ?? labels.decisionHidden),
      lines: Array.isArray(resumo?.linhas) ? resumo.linhas.map(String) : [],
      state: "pending",
      note: null,
      link: null,
      expiresAt: Number.isNaN(expiresAt) ? null : expiresAt,
    };
  } catch {
    return null;
  }
}

function cardOf(part: Part, answering: boolean): ToolCardProps {
  const name = typeof part.title === "string" && part.title ? part.title : labels.toolUnknown;
  const base = { details: detailsOf(part.input), detailsLabel: labels.toolDetails };

  if (part.state === "output-available") {
    const code = failureCode(part.output);
    return code
      ? { ...base, state: "failed", title: labels.toolFailed(name), note: toolErrorLabels[code] ?? labels.toolError }
      : { ...base, state: "done", title: labels.toolDone(name) };
  }
  if (part.state?.startsWith("input-") && answering) {
    return { ...base, state: "running", title: labels.toolRunning(name) };
  }
  return {
    ...base,
    state: "failed",
    title: labels.toolFailed(name),
    note: part.state === "output-error" ? labels.toolError : labels.toolInterrupted,
  };
}

/** `answering`: a resposta ainda está saindo. Fora disso, chamada sem desfecho foi interrompida. */
export const blocksOf = (parts: unknown[], answering: boolean): ViewBlock[] =>
  (parts as Part[]).flatMap((part, index): ViewBlock[] => {
    const key = String(index);
    if (part.type === "text" && part.text?.trim()) return [{ type: "text", key, text: part.text }];
    if (!isTool(part)) return [];
    const decision = decisionOf(part);
    return decision
      ? [{ type: "decision", key, card: decision }]
      : [{ type: "tool", key, card: cardOf(part, answering) }];
  });
