import { describe, expect, it, vi } from "vitest";
import type { StreamPart } from "@/lib/ai/run";
import { storableParts, textOf, uiStreamResponse } from "@/lib/ai/ui-stream";

/** O que sai para o navegador e o que volta para o banco. */

const streamOf = (parts: object[]) =>
  new ReadableStream<StreamPart>({
    start(controller) {
      for (const part of parts) controller.enqueue(part as StreamPart);
      controller.close();
    },
  });

const respond = (parts: object[], values: Partial<Parameters<typeof uiStreamResponse>[0]> = {}) =>
  uiStreamResponse({
    stream: streamOf(parts),
    messageId: "m1",
    metadata: { modelLabel: "Modelo" },
    errorText: () => "erro público",
    onStep: async () => {},
    onEnd: async () => {},
    onConsumed: () => {},
    headers: {},
    ...values,
  });

const SECRET = { fake: { reasoning_details: "SEGREDO" } };
const turn = [
  { type: "start" },
  { type: "start-step", request: { body: "SEGREDO" }, warnings: [] },
  { type: "reasoning-start", id: "r", providerMetadata: SECRET },
  { type: "reasoning-delta", id: "r", text: "SEGREDO" },
  { type: "reasoning-end", id: "r" },
  { type: "source", sourceType: "url", id: "s", url: "https://SEGREDO" },
  { type: "text-start", id: "t", providerMetadata: SECRET },
  { type: "text-delta", id: "t", text: "Olá", providerMetadata: SECRET },
  { type: "text-end", id: "t", providerMetadata: SECRET },
  { type: "tipo-que-ainda-nao-existe", valor: "SEGREDO" },
  { type: "finish-step", providerMetadata: SECRET, usage: {}, response: {}, finishReason: "stop" },
  { type: "finish", finishReason: "stop", totalUsage: {} },
];

describe("stream do chat", () => {
  it("raciocínio, fontes, metadados do provedor e tipo desconhecido não passam, nem para o banco", async () => {
    const onStep = vi.fn(async () => {});
    const onEnd = vi.fn(async () => {});
    const body = await respond(turn, { onStep, onEnd }).text();

    expect(body).toContain("Olá");
    expect(body).toContain('"messageId":"m1"');
    expect(body).not.toContain("SEGREDO");
    expect(onStep).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([onStep.mock.calls, onEnd.mock.calls])).not.toContain("SEGREDO");
  });

  it("o erro do provedor vira o texto público", async () => {
    const body = await respond([
      { type: "start" },
      { type: "error", error: new Error("SEGREDO do provedor") },
    ]).text();

    expect(body).toContain("erro público");
    expect(body).not.toContain("SEGREDO");
  });

  it("sem ninguém lendo, o servidor consome até o fim", async () => {
    const onEnd = vi.fn(async () => {});
    await new Promise<void>((resolve) => {
      const response = respond(turn, { onEnd, onConsumed: resolve });
      void response.body?.cancel();
    });

    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it("continuação: a mensagem segue com o mesmo id e as partes anteriores", async () => {
    let saved: unknown[] = [];
    await respond(turn, {
      continued: [{ type: "text", text: "Antes." }],
      onEnd: async (parts) => {
        saved = parts;
      },
    }).text();

    expect(textOf(saved)).toBe("Antes.\n\nOlá");
  });

  it("partes gravadas: lista branca, texto fechado e sem caractere nulo", () => {
    expect(
      storableParts([
        { type: "text", text: "a\u0000b", state: "streaming", providerMetadata: SECRET },
        { type: "reasoning", text: "SEGREDO" },
        { type: "data-qualquer", data: 1 },
        null,
        "texto",
      ]),
    ).toEqual([{ type: "text", text: "ab" }]);
  });
});
