import { describe, expect, it } from "vitest";
import {
  applyEvent,
  CUT_STREAM_MESSAGE,
  historyOf,
  newTurn,
  readRunStream,
  trimHistory,
  type HistoryMessage,
} from "@/components/agents/run-stream";
import { AGENT_RUN_LIMITS } from "@/lib/agents/limits";
import type { AgentRunEvent, AgentRunSummary } from "@/lib/schemas/agent-runs";

const summary: AgentRunSummary = {
  runId: "r",
  status: "succeeded",
  outcomeCode: null,
  message: null,
  steps: 1,
  toolCalls: 0,
  inputTokens: 1,
  outputTokens: 1,
  costMicroUsd: null,
  durationMs: 10,
  firstTokenMs: 5,
};

const events: AgentRunEvent[] = [
  { type: "start", runId: "r", modelLabel: "Modelo", fallback: false },
  { type: "text", delta: "Olá, ação 👋" },
  { type: "end", run: summary },
];

const ndjson = (list: AgentRunEvent[]) =>
  new TextEncoder().encode(list.map((event) => `${JSON.stringify(event)}\n`).join(""));

function streamOf(bytes: Uint8Array, size: number) {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (let at = 0; at < bytes.length; at += size) controller.enqueue(bytes.slice(at, at + size));
      controller.close();
    },
  });
}

async function collect(bytes: Uint8Array, size = bytes.length) {
  const seen: AgentRunEvent[] = [];
  await readRunStream(streamOf(bytes, size), (event) => seen.push(event));

  return seen;
}

describe("readRunStream", () => {
  it("lê um evento por linha", async () => {
    expect(await collect(ndjson(events))).toEqual(events);
  });

  it("junta linha e caractere partidos entre pedaços", async () => {
    for (const size of [1, 2, 3, 7]) expect(await collect(ndjson(events), size)).toEqual(events);
  });

  it("aceita a última linha sem quebra", async () => {
    expect(await collect(ndjson(events).slice(0, -1))).toEqual(events);
  });

  it("acabar sem o evento end é erro", async () => {
    await expect(collect(ndjson(events.slice(0, 2)))).rejects.toThrow(CUT_STREAM_MESSAGE);
  });

  it("linha cortada é erro", async () => {
    await expect(collect(ndjson(events).slice(0, -10))).rejects.toThrow(CUT_STREAM_MESSAGE);
  });

  it("queda da rede antes do fim é erro", async () => {
    const broken = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.error(new TypeError("network error"));
      },
    });

    await expect(readRunStream(broken, () => {})).rejects.toThrow(CUT_STREAM_MESSAGE);
  });
});

describe("applyEvent", () => {
  it("separa o texto em volta da ferramenta e tira a chamada quando o passo chega", () => {
    let turn = applyEvent(newTurn(1, "oi"), { type: "text", delta: "Vou ver." });
    turn = applyEvent(turn, { type: "tool", name: "buscar", title: "Buscar" });
    expect(turn.calling).toEqual(["buscar"]);

    turn = applyEvent(turn, {
      type: "step",
      step: {
        seq: 2,
        kind: "tool",
        toolName: "buscar",
        toolTitle: "Buscar",
        toolCategory: "read",
        status: "ok",
        errorCode: null,
        durationMs: 3,
        inputTokens: null,
        outputTokens: null,
        costMicroUsd: null,
        content: null,
      },
    });
    turn = applyEvent(turn, { type: "text", delta: "Pronto." });

    expect(turn.calling).toEqual([]);
    expect(turn.answer).toBe("Vou ver.\n\nPronto.");
  });

  it("só o turno terminado e com resposta entra na conversa", () => {
    const done = { ...newTurn(1, "a"), answer: "b", end: summary };
    const failed = { ...newTurn(2, "c"), answer: "d", error: "x" };
    const empty = { ...newTurn(3, "e"), end: summary };

    expect(historyOf([done, failed, empty])).toEqual([
      { role: "user", text: "a" },
      { role: "assistant", text: "b" },
    ]);
  });
});

const conversation = (pairs: number, length = 1): HistoryMessage[] =>
  Array.from({ length: pairs }, (_, index) => [
    { role: "user" as const, text: `${index}`.padEnd(length, "p") },
    { role: "assistant" as const, text: `${index}`.padEnd(length, "r") },
  ]).flat();

describe("trimHistory", () => {
  it("não mexe no que cabe", () => {
    expect(trimHistory(conversation(3))).toEqual(conversation(3));
  });

  it("corta as mais antigas pelo número de mensagens", () => {
    const kept = trimHistory(conversation(15));

    expect(kept).toHaveLength(AGENT_RUN_LIMITS.historyMessages);
    expect(kept).toEqual(conversation(15).slice(-20));
  });

  it("corta pelo tamanho e começa pela pessoa", () => {
    const kept = trimHistory(conversation(5, 3_000));

    expect(kept.reduce((sum, { text }) => sum + text.length, 0)).toBeLessThanOrEqual(
      AGENT_RUN_LIMITS.historyText,
    );
    expect(kept).toEqual(conversation(5, 3_000).slice(-4));
    expect(kept[0]?.role).toBe("user");
  });

  it("resposta maior que o teto esvazia a conversa", () => {
    expect(trimHistory(conversation(1, AGENT_RUN_LIMITS.historyText))).toEqual([]);
  });
});
