import { labels, toolArgumentLabels, toolErrorLabels } from "@/components/ai-chat/labels";
import type { ToolCardProps } from "@/components/ai/tool-card";

/** As partes de uma resposta, na ordem em que aconteceram: texto e ferramentas. */
export type ViewBlock =
  | { type: "text"; key: string; text: string }
  | { type: "tool"; key: string; card: ToolCardProps };

type Part = {
  type?: string;
  text?: string;
  title?: unknown;
  state?: string;
  input?: unknown;
  output?: unknown;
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
    return isTool(part) ? [{ type: "tool", key, card: cardOf(part, answering) }] : [];
  });
