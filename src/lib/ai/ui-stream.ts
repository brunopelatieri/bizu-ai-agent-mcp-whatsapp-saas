import {
  consumeStream,
  convertToModelMessages,
  createUIMessageStreamResponse,
  type ModelMessage,
  toUIMessageStream,
  type UIMessage,
} from "ai";
import type { StreamPart } from "@/lib/ai/run";

/**
 * A ponte entre o stream do modelo e o protocolo de UI do AI SDK. Mora aqui porque só `src/lib/ai/`
 * importa o SDK.
 *
 * O raciocínio e os metadados do provedor **não passam** (C28): nem para o navegador, nem para o
 * banco. `sendReasoning: false` não basta, porque há provedor que copia o texto do raciocínio para os
 * metadados da parte de texto ou de ferramenta. A lista é do que passa, não do que sai: um tipo novo
 * do SDK fica de fora até alguém decidir.
 */

const STREAM_TYPES: ReadonlySet<string> = new Set([
  "start",
  "start-step",
  "reset-step",
  "text-start",
  "text-delta",
  "text-end",
  "tool-input-start",
  "tool-input-delta",
  "tool-input-end",
  "tool-call",
  "tool-result",
  "tool-error",
  "finish-step",
  "finish",
  "abort",
  "error",
]);

const PROVIDER_KEYS: ReadonlySet<string> = new Set([
  "providerMetadata",
  "callProviderMetadata",
  "resultProviderMetadata",
  "providerOptions",
  "toolMetadata",
  "citations",
]);

const withoutProviderKeys = <T extends object>(value: T): T =>
  Object.fromEntries(Object.entries(value).filter(([key]) => !PROVIDER_KEYS.has(key))) as T;

function onlyVisible() {
  return new TransformStream<StreamPart, StreamPart>({
    transform(part, controller) {
      if (STREAM_TYPES.has(part.type)) controller.enqueue(withoutProviderKeys(part));
    },
  });
}

const isStoredType = (type: unknown): type is string =>
  typeof type === "string" &&
  (type === "text" || type === "step-start" || type === "dynamic-tool" || type.startsWith("tool-"));

/** O desfecho de uma ferramenta na conversa gravada. No próprio turno o modelo recebeu o inteiro. */
export const STORED_OUTPUT_MAX_BYTES = 8 * 1024;
const OUTPUT_CUT = " … [resultado cortado: chame a ferramenta de novo se precisar do resto]";

const STRING_CUT = "… [cortado]";

/**
 * Encurta os textos longos e mantém o formato: a lista de fontes de uma busca, que a tela lê, sobrevive
 * inteira. `null`: não é JSON, ou nem assim coube.
 */
function shorterJson(text: string, max: number): string | null {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null) return null;

  for (const limit of [1_000, 400, 100]) {
    const short = JSON.stringify(value, (_key, item) =>
      typeof item === "string" && item.length > limit
        ? // O corte pode partir um emoji: a metade solta não é texto que o Postgres aceite.
          item.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "") + STRING_CUT
        : item,
    );
    if (Buffer.byteLength(short) <= max) return short;
  }
  return null;
}

function withShortOutput<T extends object>(part: T): T {
  if (!("output" in part) || part.output === undefined) return part;
  const text = typeof part.output === "string" ? part.output : JSON.stringify(part.output);
  const bytes = Buffer.from(text);
  if (bytes.length <= STORED_OUTPUT_MAX_BYTES) return part;

  const short = shorterJson(text, STORED_OUTPUT_MAX_BYTES);
  if (short) return { ...part, output: short };

  const room = STORED_OUTPUT_MAX_BYTES - Buffer.byteLength(OUTPUT_CUT);
  // O corte por bytes pode partir o último caractere.
  const kept = bytes.subarray(0, room).toString("utf8").replace(/\uFFFD+$/, "");
  return { ...part, output: kept + OUTPUT_CUT };
}

/** As partes que podem ir ao banco: segunda barreira, para quem monta a mensagem por outro caminho. */
export function storableParts(parts: readonly unknown[]): unknown[] {
  return parts
    .filter(
      (part): part is { type: string } =>
        typeof part === "object" && part !== null && "type" in part && isStoredType(part.type),
    )
    .map((part) =>
      // Um texto cortado no meio chega marcado como `streaming`: gravado, ele já terminou.
      part.type === "text"
        ? // O Postgres não guarda o caractere nulo.
          { type: "text", text: String((part as { text?: unknown }).text ?? "").replaceAll("\u0000", "") }
        : withShortOutput(withoutProviderKeys(part)),
    );
}

/** O texto visível de uma mensagem, para a busca. */
export const textOf = (parts: readonly unknown[]) =>
  (parts as Array<{ type?: string; text?: string }>)
    .filter((part) => part.type === "text" && part.text)
    .map((part) => part.text)
    .join("\n\n")
    .trim();

export type UiStreamInput = {
  stream: ReadableStream<StreamPart>;
  /** O id da mensagem do assistente: vai no início do stream, para a tela e o banco concordarem. */
  messageId: string;
  /** Na continuação, as partes já gravadas: a resposta segue na mesma mensagem. */
  continued?: unknown[];
  metadata: Record<string, unknown>;
  /** O texto que o navegador recebe no erro. Nunca o erro original. */
  errorText(error: unknown): string;
  /** Depois de cada passo, com a mensagem até ali. */
  onStep(parts: unknown[]): Promise<void>;
  /** No fim, também com o turno cortado: aí a mensagem é parcial. */
  onEnd(parts: unknown[]): Promise<void>;
  /**
   * O stream foi consumido até o fim **no servidor**, ou quebrou. O turno não depende do navegador:
   * quem o puxa até o fim é esta cópia (C16).
   */
  onConsumed(): void;
  headers: Record<string, string>;
};

export function uiStreamResponse(input: UiStreamInput): Response {
  const { messageId, continued } = input;
  const original: UIMessage[] = continued
    ? [{ id: messageId, role: "assistant", parts: continued as UIMessage["parts"] }]
    : [];

  const stream = toUIMessageStream({
    stream: input.stream.pipeThrough(onlyVisible()),
    sendReasoning: false,
    sendSources: false,
    originalMessages: original,
    generateMessageId: () => messageId,
    messageMetadata: ({ part }) => (part.type === "start" ? input.metadata : undefined),
    onError: input.errorText,
    onStepEnd: ({ responseMessage }) => input.onStep(storableParts(responseMessage.parts)),
    onEnd: ({ responseMessage }) => input.onEnd(storableParts(responseMessage.parts)),
  });

  return createUIMessageStreamResponse({
    stream,
    headers: input.headers,
    consumeSseStream: ({ stream: copy }) => {
      // O erro já virou desfecho em `run.ts`; aqui só interessa que acabou.
      void consumeStream({ stream: copy, onError: () => {} }).finally(input.onConsumed);
    },
  });
}

export type HistoryMessage = { role: "user" | "assistant"; parts: unknown[] };

export const toModelMessages = (messages: HistoryMessage[]): Promise<ModelMessage[]> =>
  convertToModelMessages(messages as Array<Omit<UIMessage, "id">>);
