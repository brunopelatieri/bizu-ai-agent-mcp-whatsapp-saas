import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withTenant } from "@/db/rls";
import { aiMessage, aiThread } from "@/db/schema";
import type { AiChatConfig, AiThreadList } from "@/lib/schemas/ai-chat";
import {
  type ChatTenant,
  chatEnv,
  chatTenant,
  chunksOf,
  codeOf,
  defaultTestModel,
  endChat,
  script,
  send,
  settledThread,
  threadOf,
} from "./ai-chat-helpers";
import { currentDefaultModel, removeTenants, tenantWithLimit } from "./ai-helpers";
import { asPlatform } from "./billing-helpers";
import { addMember, call, connectOwner, createUser } from "./tenant-helpers";

/** A conversa é da pessoa (C18), dentro da organização: quem mais pedir recebe 404. */

let owner: postgres.Sql;
let a: ChatTenant;
let b: ChatTenant;
let threadId: string;
let previousDefault: string | null;
let restoreEnv = () => {};

beforeAll(async () => {
  owner = connectOwner();
  previousDefault = await currentDefaultModel();
  await endChat(null);
  await defaultTestModel();
  restoreEnv = chatEnv();
  a = await chatTenant(owner);
  b = await chatTenant(owner);

  script([{ text: "resposta com abacaxi" }]);
  threadId = randomUUID();
  await chunksOf(await send(a.member.cookie, threadId, "Assunto reservado 100%"));
  await settledThread(a.member.cookie, threadId);
}, 60_000);

afterAll(async () => {
  restoreEnv();
  await endChat(previousDefault);
  await removeTenants(owner, [a.tenantId, b.tenantId]);
  await owner.end();
});

const listOf = async (cookie: string, query = "") =>
  ((await (await call("GET", `/api/ai/threads${query}`, { cookie })).json()) as AiThreadList).threads;

const everyRoute = (cookie: string) => [
  call("GET", `/api/ai/threads/${threadId}`, { cookie }),
  call("PATCH", `/api/ai/threads/${threadId}`, { cookie, body: { title: "invadida" } }),
  call("DELETE", `/api/ai/threads/${threadId}`, { cookie }),
  call("POST", `/api/ai/threads/${threadId}/stop`, { cookie }),
];

describe("isolamento", () => {
  it("nem o owner da organização, nem outra organização, leem ou mexem na conversa", async () => {
    script([{ text: "não deveria responder" }]);

    for (const cookie of [a.owner.cookie, b.owner.cookie, b.member.cookie]) {
      for (const response of await Promise.all(everyRoute(cookie))) {
        expect(response.status).toBe(404);
        expect(await response.text()).not.toMatch(/reservado|abacaxi/);
      }
      expect(await listOf(cookie)).toEqual([]);
      expect(await listOf(cookie, "?q=abacaxi")).toEqual([]);
    }
    expect((await threadOf(a.member.cookie, threadId)).thread.title).toBe("Assunto reservado 100%");
  });

  it("id de conversa alheia no pedido é 404, não grava nada e não gasta a vaga", async () => {
    const provider = script([{ text: "x" }]);

    for (const cookie of [a.owner.cookie, b.member.cookie]) {
      const response = await send(cookie, threadId, "entrei");
      expect(response.status).toBe(404);
      const again = await call("POST", "/api/ai/chat", { cookie, body: { threadId, kind: "continue" } });
      expect(again.status).toBe(404);
    }
    expect(provider.calls).toHaveLength(0);
    expect((await threadOf(a.member.cookie, threadId)).messages).toHaveLength(2);
    const months = await asPlatform(
      owner,
      (tx) => tx`select messages from ai_usage_month where tenant_id = ${b.tenantId}`,
    );
    expect(months.every(({ messages }) => messages === 0)).toBe(true);
  });

  it("a mesma pessoa em outra organização não vê a conversa da primeira, e o aviso é por organização", async () => {
    await addMember(owner, b.tenantId, a.member, "member");
    const cookie = a.member.cookie;

    const config = (await (await call("GET", "/api/ai/config", { cookie })).json()) as AiChatConfig;
    expect(config.notice.accepted).toBe(false);
    expect((await call("GET", `/api/ai/threads/${threadId}`, { cookie })).status).toBe(404);
    expect(await listOf(cookie)).toEqual([]);
    script([{ text: "x" }]);
    expect(await codeOf(await send(cookie, randomUUID()))).toBe("AI_NOTICE_REQUIRED");

    await call("POST", "/api/tenant/active", { cookie, body: { tenantId: a.tenantId } });
    expect((await threadOf(cookie, threadId)).messages).toHaveLength(2);
  });

  it("a RLS separa as organizações mesmo sem o filtro do código", async () => {
    const seen = await withTenant(b.tenantId, async (tx) => ({
      threads: await tx.select().from(aiThread),
      messages: await tx.select().from(aiMessage),
    }));
    expect(seen).toEqual({ threads: [], messages: [] });
  });

  it("busca: título e texto, com os curingas do SQL como texto comum", async () => {
    const cookie = a.member.cookie;
    expect(await listOf(cookie, "?q=RESERVADO")).toHaveLength(1);
    expect(await listOf(cookie, "?q=abacaxi")).toHaveLength(1);
    expect(await listOf(cookie, `?q=${encodeURIComponent("100%")}`)).toHaveLength(1);
    expect(await listOf(cookie, `?q=${encodeURIComponent("%zzz%")}`)).toHaveLength(0);
    expect(await listOf(cookie, "?q=_")).toHaveLength(0);
  });

  it("a lista tem páginas, sem repetir nem pular", async () => {
    const reader = await createUser(owner);
    await addMember(owner, a.tenantId, reader, "member");
    await asPlatform(
      owner,
      (tx) => tx`
        insert into ai_thread (id, scope, tenant_id, user_id, title, last_message_at)
        select gen_random_uuid(), 'tenant', ${a.tenantId}, ${reader.id}, 'c' || n, now() - (n / 3) * interval '1 minute'
        from generate_series(1, 65) n
      `,
    );
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const response = await call(
        "GET",
        `/api/ai/threads${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`,
        { cookie: reader.cookie },
      );
      const page = (await response.json()) as AiThreadList;
      seen.push(...page.threads.map(({ id }) => id));
      cursor = page.nextCursor;
    } while (cursor);

    expect(seen).toHaveLength(65);
    expect(new Set(seen).size).toBe(65);
    expect((await call("GET", "/api/ai/threads?cursor=lixo", { cookie: reader.cookie })).status).toBe(400);
  });

  it("mensagens antigas vêm por `before`", async () => {
    const id = randomUUID();
    await asPlatform(owner, async (tx) => {
      await tx`
        insert into ai_thread (id, scope, tenant_id, user_id, title, message_count)
        values (${id}, 'tenant', ${a.tenantId}, ${a.member.id}, 'longa', 120)
      `;
      await tx`
        insert into ai_message (thread_id, tenant_id, seq, role, text)
        select ${id}, ${a.tenantId}, n, 'user', 'm' || n from generate_series(1, 120) n
      `;
    });

    const last = await threadOf(a.member.cookie, id);
    expect(last.messages.map(({ seq }) => seq)).toEqual(Array.from({ length: 50 }, (_, i) => i + 71));
    expect(last.nextBefore).toBe(71);
    const response = await call("GET", `/api/ai/threads/${id}?before=21`, { cookie: a.member.cookie });
    const first = (await response.json()) as typeof last;
    expect(first.messages).toHaveLength(20);
    expect(first.nextBefore).toBeNull();
  });
});

describe("uso da organização", () => {
  it("o owner vê a contagem por pessoa, sem conteúdo; o membro não vê", async () => {
    await tenantWithLimit(owner, a.tenantId, 1000);
    const response = await call("GET", "/api/ai/usage", { cookie: a.owner.cookie });
    const text = await response.text();

    expect(JSON.parse(text)).toMatchObject({
      used: 1,
      limit: 1000,
      byPerson: [{ userId: a.member.id, name: "Pessoa Teste", messages: 1 }],
    });
    expect(text).not.toMatch(/reservado|abacaxi/);
    expect(await codeOf(await call("GET", "/api/ai/usage", { cookie: a.member.cookie }))).toBe(
      "PERMISSION_DENIED",
    );
  });
});
