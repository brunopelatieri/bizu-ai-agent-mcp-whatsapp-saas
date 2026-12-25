import { randomUUID } from "node:crypto";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { serve } from "@hono/node-server";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api } from "@/api/app";
import type { AiChatConfig } from "@/lib/schemas/ai-chat";
import {
  type ChatTenant,
  chatEnv,
  chatTenant,
  codeOf,
  defaultTestModel,
  endChat,
  enableChat,
  script,
  send,
  settledThread,
} from "./ai-chat-helpers";
import { currentDefaultModel, removeTenants } from "./ai-helpers";
import { APP_ORIGIN, call, connectOwner } from "./tenant-helpers";

/** O contrato de `/api/ai/*`: corpo, tamanhos, origem e o protocolo de stream sobre HTTP de verdade. */

let owner: postgres.Sql;
let team: ChatTenant;
let server: Server;
let base: string;
let previousDefault: string | null;
let restoreEnv = () => {};

beforeAll(async () => {
  owner = connectOwner();
  previousDefault = await currentDefaultModel();
  await endChat(null);
  await defaultTestModel();
  restoreEnv = chatEnv();
  team = await chatTenant(owner);
  server = await new Promise<Server>((resolve) => {
    const instance = serve({ fetch: api.fetch, port: 0 }, () => resolve(instance as Server));
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  restoreEnv();
  await endChat(previousDefault);
  await removeTenants(owner, [team.tenantId]);
  await owner.end();
});

const http = (method: string, path: string, cookie: string, body?: string) =>
  fetch(`${base}${path}`, {
    method,
    body,
    headers: {
      Cookie: cookie,
      Origin: APP_ORIGIN,
      "X-Forwarded-For": "10.44.0.1",
      ...(body !== undefined && { "Content-Type": "application/json" }),
    },
  });

const chat = (body: unknown) =>
  call("POST", "/api/ai/chat", { cookie: team.member.cookie, body });

describe("o corpo do pedido", () => {
  const threadId = randomUUID();

  it.each([
    ["sem conversa", { kind: "message", message: { text: "oi" } }],
    ["id que não é uuid", { threadId: "1", kind: "message", message: { text: "oi" } }],
    ["mensagem vazia", { threadId, kind: "message", message: { text: "  " } }],
    ["pergunta sem mensagem", { threadId, kind: "message" }],
    ["continuação com mensagem", { threadId, kind: "continue", message: { text: "oi" } }],
    ["tipo desconhecido", { threadId, kind: "retry", message: { text: "oi" } }],
    ["histórico do navegador", { threadId, kind: "message", message: { text: "oi" }, messages: [] }],
    ["papel na mensagem", { threadId, kind: "message", message: { text: "oi", role: "system" } }],
  ])("%s é 400", async (_name, body) => {
    const provider = script([{ text: "x" }]);
    expect((await chat(body)).status).toBe(400);
    expect(provider.calls).toHaveLength(0);
  });

  it("acima de 64 KB é 413", async () => {
    const response = await http(
      "POST",
      "/api/ai/chat",
      team.member.cookie,
      JSON.stringify({ threadId, kind: "message", message: { text: "x".repeat(70_000) } }),
    ).catch(() => null);
    // O servidor pode fechar o socket com o corpo ainda em trânsito.
    if (response) expect(response.status).toBe(413);
  });

  it("de outra origem é recusado", async () => {
    const response = await call("POST", "/api/ai/chat", {
      cookie: team.member.cookie,
      origin: "https://evil.example",
      body: { threadId, kind: "message", message: { text: "oi" } },
    });
    expect(response.status).toBe(403);
  });
});

describe("sobre o servidor Node", () => {
  it("o primeiro pedaço chega antes do fim da resposta", async () => {
    script([{ text: "uma resposta que demora a terminar de sair", delayMs: 60 }]);
    const id = randomUUID();
    const started = performance.now();
    const response = await http(
      "POST",
      "/api/ai/chat",
      team.member.cookie,
      JSON.stringify({ threadId: id, kind: "message", message: { text: "oi" } }),
    );
    expect(response.headers.get("content-type")).toContain("text/event-stream");

    const decoder = new TextDecoder();
    let firstText = 0;
    let body = "";
    for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
      body += decoder.decode(chunk, { stream: true });
      if (!firstText && body.includes("text-delta")) firstText = performance.now() - started;
    }
    const total = performance.now() - started;

    expect(body.trimEnd().endsWith("[DONE]")).toBe(true);
    expect(total - firstText).toBeGreaterThan(200);
    await settledThread(team.member.cookie, id);
  });

  it("navegador que some no meio: o servidor termina e grava", async () => {
    script([{ text: "resposta completa mesmo sem ninguém lendo", delayMs: 40 }]);
    const id = randomUUID();
    const controller = new AbortController();
    const response = await fetch(`${base}/api/ai/chat`, {
      method: "POST",
      signal: controller.signal,
      body: JSON.stringify({ threadId: id, kind: "message", message: { text: "oi" } }),
      headers: {
        Cookie: team.member.cookie,
        Origin: APP_ORIGIN,
        "X-Forwarded-For": "10.44.0.1",
        "Content-Type": "application/json",
      },
    });
    await response.body?.getReader().read();
    controller.abort();

    const { messages } = await settledThread(team.member.cookie, id);
    expect(messages[1]?.status).toBe("complete");
    expect(JSON.stringify(messages[1]?.parts)).toContain("mesmo sem ninguém lendo");
  });

  it("DELETE e POST sem corpo chegam à regra de negócio", async () => {
    const id = randomUUID();
    expect((await http("DELETE", `/api/ai/threads/${id}`, team.member.cookie)).status).toBe(404);
    expect((await http("POST", `/api/ai/threads/${id}/stop`, team.member.cookie)).status).toBe(404);
    expect((await http("POST", "/api/ai/settings/disable", team.owner.cookie)).status).toBe(200);
    await enableChat(team.owner.cookie);
  });
});

describe("GET /api/ai/config", () => {
  it("traz só o que a tela precisa: rótulo do modelo, nunca o provedor nem o id dele", async () => {
    const response = await call("GET", "/api/ai/config", { cookie: team.member.cookie });
    const text = await response.text();
    const config = JSON.parse(text) as AiChatConfig;

    expect(config).toMatchObject({
      notice: { accepted: true },
      defaultModel: { label: "Modelo padrão" },
      modelChoiceEnabled: true,
      readOnly: false,
      canManage: false,
    });
    expect(text).not.toMatch(/test-ia|"provider"|PerMtok|chave-de-teste/);
  });

  it("sem modelo que rode, o padrão é nulo e a pergunta é recusada sem gastar nada", async () => {
    const restore = chatEnv({ AI_OPENROUTER_API_KEY: undefined });
    try {
      const response = await call("GET", "/api/ai/config", { cookie: team.member.cookie });
      expect(((await response.json()) as AiChatConfig).defaultModel).toBeNull();
      const id = randomUUID();
      const refused = await send(team.member.cookie, id);
      expect(refused.status).toBe(503);
      expect(await codeOf(refused)).toBe("AI_NO_KEY");
      expect((await call("GET", `/api/ai/threads/${id}`, { cookie: team.member.cookie })).status).toBe(404);
    } finally {
      restore();
    }
  });
});
