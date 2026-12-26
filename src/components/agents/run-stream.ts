import { AGENT_RUN_LIMITS } from "@/lib/agents/limits";
import { apiFetch, ApiError } from "@/lib/api/client";
import type {
  AgentRunEvent,
  AgentRunStepView,
  AgentRunSummary,
  PlaygroundRunInput,
} from "@/lib/schemas/agent-runs";

/**
 * O lado da tela de uma execução de teste: o pedido, a leitura do stream NDJSON, o que cada evento muda
 * no turno e o corte da conversa de teste.
 */

export const CUT_STREAM_MESSAGE =
  "A resposta foi cortada antes do fim. Veja em Execuções o que aconteceu.";

function parseEvent(line: string): AgentRunEvent {
  try {
    return JSON.parse(line) as AgentRunEvent;
  } catch {
    throw new Error(CUT_STREAM_MESSAGE);
  }
}

/** Um JSON por linha; o pedaço da rede pode cortar a linha e até um caractere no meio. */
export async function readRunStream(
  body: ReadableStream<Uint8Array>,
  onEvent: (event: AgentRunEvent) => void,
) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let ended = false;

  const consume = (line: string) => {
    if (!line.trim()) return;
    const event = parseEvent(line);
    if (event.type === "end") ended = true;
    onEvent(event);
  };

  try {
    for (;;) {
      const { done, value } = await reader.read();
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      lines.forEach(consume);
      if (done) break;
    }
    consume(buffer);
  } catch (error) {
    // Depois do `end` não há mais o que perder.
    if (!ended) throw error instanceof TypeError ? new Error(CUT_STREAM_MESSAGE) : error;
  } finally {
    reader.releaseLock();
  }

  if (!ended) throw new Error(CUT_STREAM_MESSAGE);
}

/** `apiFetch` lê o corpo inteiro como JSON; o stream precisa do `fetch` cru. */
export async function streamPlayground(
  agentId: string,
  input: PlaygroundRunInput,
  onEvent: (event: AgentRunEvent) => void,
  signal: AbortSignal,
) {
  const response = await fetch(`/api/agents/${agentId}/playground`, {
    method: "POST",
    credentials: "same-origin",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });

  if (!response.ok || !response.body) {
    const body = (await response.json().catch(() => null)) as {
      error?: string;
      code?: string;
    } | null;
    // Sessão vencida: quem sabe sair dela é o `apiFetch`.
    if (response.status === 401) await apiFetch("/api/me").catch(() => {});

    throw new ApiError(
      body?.error ?? "Não foi possível concluir a solicitação.",
      response.status,
      body?.code,
    );
  }

  await readRunStream(response.body, onEvent);
}

export type Turn = {
  key: number;
  input: string;
  runId: string | null;
  modelLabel: string | null;
  fallback: boolean;
  answer: string;
  steps: AgentRunStepView[];
  /** Nome da ferramenta → título em português. */
  titles: Record<string, string>;
  /** Ferramentas chamadas cujo passo ainda não chegou. */
  calling: string[];
  end: AgentRunSummary | null;
  error: string | null;
};

export const newTurn = (key: number, input: string): Turn => ({
  key,
  input,
  runId: null,
  modelLabel: null,
  fallback: false,
  answer: "",
  steps: [],
  titles: {},
  calling: [],
  end: null,
  error: null,
});

export function applyEvent(turn: Turn, event: AgentRunEvent): Turn {
  switch (event.type) {
    case "start":
      return {
        ...turn,
        runId: event.runId,
        modelLabel: event.modelLabel,
        fallback: event.fallback,
      };
    case "text":
      return { ...turn, answer: turn.answer + event.delta };
    case "tool":
      return {
        ...turn,
        // O texto de antes e o de depois da ferramenta são parágrafos diferentes.
        answer: turn.answer && !turn.answer.endsWith("\n\n") ? `${turn.answer}\n\n` : turn.answer,
        titles: { ...turn.titles, [event.name]: event.title },
        calling: [...turn.calling, event.name],
      };
    case "step": {
      const index = turn.calling.indexOf(event.step.toolName ?? "");

      return {
        ...turn,
        steps: [...turn.steps, event.step],
        calling: index < 0 ? turn.calling : turn.calling.filter((_, at) => at !== index),
      };
    }
    case "end":
      return { ...turn, end: event.run, calling: [] };
    default:
      return turn;
  }
}

export type HistoryMessage = { role: "user" | "assistant"; text: string };

/** Só entra o turno que terminou e respondeu: pergunta sem resposta não vira conversa. */
export function historyOf(turns: Turn[]): HistoryMessage[] {
  return turns.flatMap((turn) => {
    const answer = turn.answer.trim();
    if (!turn.end || !answer) return [];

    return [
      { role: "user" as const, text: turn.input },
      { role: "assistant" as const, text: answer },
    ];
  });
}

/** Os tetos da API: saem as mensagens mais antigas, e a conversa começa sempre pela pessoa. */
export function trimHistory(history: HistoryMessage[]): HistoryMessage[] {
  let kept = history.slice(-AGENT_RUN_LIMITS.historyMessages);
  let total = kept.reduce((sum, { text }) => sum + text.length, 0);

  while (kept.length > 0 && (total > AGENT_RUN_LIMITS.historyText || kept[0]?.role !== "user")) {
    total -= kept[0]?.text.length ?? 0;
    kept = kept.slice(1);
  }

  return kept;
}
