import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { MeResponse } from "@/lib/auth/types";
import {
  acceptNotice,
  type ChatTenant,
  chatEnv,
  chatTenant,
  chunksOf,
  codeOf,
  defaultTestModel,
  enableChat,
  endChat,
  PASSWORD,
  script,
  send,
  settingsOf,
  settledThread,
  threadOf,
} from "./ai-chat-helpers";
import { currentDefaultModel, overrideEnv, removeTenants, tenantWithLimit } from "./ai-helpers";
import { asPlatform } from "./billing-helpers";
import { createTenantRow } from "./channels-helpers";
import { addMember, call, connectOwner, createUser, type TestUser } from "./tenant-helpers";

/** Tudo o que fecha o assistente: módulo, plano, interruptor do owner, termo, aviso e somente leitura. */

let owner: postgres.Sql;
let team: ChatTenant;
let previousDefault: string | null;
let restoreEnv = () => {};
const extra: string[] = [];

beforeAll(async () => {
  owner = connectOwner();
  previousDefault = await currentDefaultModel();
  await endChat(null);
  await defaultTestModel();
  restoreEnv = chatEnv();
  team = await chatTenant(owner);
}, 60_000);

afterAll(async () => {
  restoreEnv();
  await endChat(previousDefault);
  await removeTenants(owner, [team.tenantId, ...extra]);
  await owner.end();
});

const anyId = randomUUID();
const routes = [
  ["GET", "/api/ai/config"],
  ["POST", "/api/ai/notice"],
  ["GET", "/api/ai/threads"],
  ["GET", `/api/ai/threads/${anyId}`],
  ["PATCH", `/api/ai/threads/${anyId}`],
  ["DELETE", `/api/ai/threads/${anyId}`],
  ["POST", `/api/ai/threads/${anyId}/stop`],
  ["POST", "/api/ai/chat"],
  ["GET", "/api/ai/settings"],
  ["PUT", "/api/ai/settings"],
  ["POST", "/api/ai/settings/disable"],
  ["GET", "/api/ai/usage"],
  ["GET", "/api/ai/keys"],
  ["PUT", "/api/ai/keys/fake"],
  ["DELETE", "/api/ai/keys/fake"],
] as const;
const forChat = routes.filter(([, path]) => !/settings|usage|keys/.test(path));

const request = (method: string, path: string, cookie?: string) =>
  call(method, path, { cookie, body: method === "GET" || method === "DELETE" ? undefined : {} });

const chatOf = async (cookie: string) =>
  ((await (await call("GET", "/api/me", { cookie })).json()) as MeResponse).ai;

const refusedForAll = async (cookie: string) => {
  for (const [method, path] of forChat) {
    const response = await request(method, path, cookie);
    expect([method, path, response.status, await codeOf(response)]).toEqual([
      method,
      path,
      403,
      "AI_DISABLED",
    ]);
  }
};

async function newTenant(features = ["ai_chat"]): Promise<{ id: string; user: TestUser }> {
  const id = await createTenantRow(owner, `ia-${randomUUID().slice(0, 8)}`);
  extra.push(id);
  const user = await createUser(owner);
  await addMember(owner, id, user, "owner");
  await tenantWithLimit(owner, id, 10, { features });
  return { id, user };
}

describe("módulo desligado", () => {
  it("toda rota é 404, com e sem sessão, e /api/me não fala de IA", async () => {
    const restore = overrideEnv({ AI_CHAT_ENABLED: false });
    try {
      for (const [method, path] of routes) {
        for (const cookie of [undefined, team.owner.cookie]) {
          expect((await request(method, path, cookie)).status, `${method} ${path}`).toBe(404);
        }
      }
      expect(await chatOf(team.owner.cookie)).toBeUndefined();
    } finally {
      restore();
    }
  });
});

describe("ligar e desligar", () => {
  it("nasce desligado; ligar pede owner, termo vigente e senha", async () => {
    const { user } = await newTenant();
    await refusedForAll(user.cookie);
    expect((await chatOf(user.cookie))?.chat).toEqual({ enabled: false, manage: true });

    const { terms } = await settingsOf(user.cookie);
    const put = (body: object) => call("PUT", "/api/ai/settings", { cookie: user.cookie, body });
    const identity = { password: PASSWORD };
    expect(await codeOf(await put({ enabled: true, identity }))).toBe("AI_TERMS_REQUIRED");
    expect(await codeOf(await put({ enabled: true, identity, acceptTerms: "velha" }))).toBe("AI_TERMS_REQUIRED");
    expect(await codeOf(await put({ enabled: true, acceptTerms: terms.version }))).toBe("IDENTITY_REQUIRED");
    const wrong = await put({
      enabled: true,
      acceptTerms: terms.version,
      identity: { password: "errada-errada-1" },
    });
    expect(await codeOf(wrong)).toBe("INVALID_CREDENTIALS");
    expect((await settingsOf(user.cookie)).enabled).toBe(false);
  });

  it("ligar grava o aceite, audita sem o texto e mostra o assistente; desligar fecha tudo", async () => {
    const { id, user } = await newTenant();
    await enableChat(user.cookie, { instructions: "INSTRUCAO-RESERVADA" });
    expect((await chatOf(user.cookie))?.chat).toEqual({ enabled: true, manage: true });
    expect(await settingsOf(user.cookie)).toMatchObject({
      enabled: true,
      instructions: "INSTRUCAO-RESERVADA",
      terms: { acceptedVersion: expect.any(String), acceptedAt: expect.any(String) },
    });

    const off = await call("POST", "/api/ai/settings/disable", { cookie: user.cookie });
    expect(off.status).toBe(200);
    await refusedForAll(user.cookie);

    const audit = await asPlatform(
      owner,
      (tx) => tx`select action, metadata from audit_log where tenant_id = ${id} and action like 'ai.%' order by created_at`,
    );
    expect(audit.map(({ action }) => action).sort()).toEqual([
      "ai.setting_updated",
      "ai.setting_updated",
      "ai.terms_accepted",
    ]);
    expect(JSON.stringify(audit)).not.toContain("INSTRUCAO");
  });

  it("sem aceite, `enabled` não religa o que outra sessão desligou depois da conferência da rota", async () => {
    const { id, user } = await newTenant();
    await enableChat(user.cookie);
    const again = () =>
      call("PUT", "/api/ai/settings", { cookie: user.cookie, body: { enabled: true } });
    expect((await again()).status).toBe(200);

    // A rota lê "ligado", e a gravação fica presa na linha até o desligamento ser confirmado.
    let late: ReturnType<typeof again> | undefined;
    await asPlatform(owner, async (tx) => {
      await tx`update ai_tenant_setting set enabled = false where tenant_id = ${id}`;
      late = again();
      await vi.waitFor(
        async () => {
          const waiting = await tx`
            select 1 from pg_locks where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`;
          expect(waiting.length).toBeGreaterThan(0);
        },
        { timeout: 5_000 },
      );
    });

    const response = await (late as ReturnType<typeof again>);
    expect(response.status).toBe(409);
    expect(await codeOf(response)).toBe("AI_TERMS_REQUIRED");
    expect((await settingsOf(user.cookie)).enabled).toBe(false);
  });

  it("termo novo desliga até novo aceite", async () => {
    const { id, user } = await newTenant();
    await enableChat(user.cookie);
    await asPlatform(
      owner,
      (tx) => tx`update ai_tenant_setting set terms_version = '2000-01' where tenant_id = ${id}`,
    );

    await refusedForAll(user.cookie);
    expect((await settingsOf(user.cookie)).enabled).toBe(false);
    // Mudar outro campo não religa por tabela.
    const put = await call("PUT", "/api/ai/settings", {
      cookie: user.cookie,
      body: { instructions: "x" },
    });
    expect(put.status).toBe(200);
    expect((await settingsOf(user.cookie)).enabled).toBe(false);
  });

  it("plano sem a feature: fechado, a tela de gestão abre e não deixa ligar", async () => {
    const { user } = await newTenant([]);
    await refusedForAll(user.cookie);
    const settings = await settingsOf(user.cookie);
    expect(settings.featureInPlan).toBe(false);
    const put = await call("PUT", "/api/ai/settings", {
      cookie: user.cookie,
      body: { enabled: true, acceptTerms: settings.terms.version, identity: { password: PASSWORD } },
    });
    expect(put.status).toBe(403);
    expect(await codeOf(put)).toBe("AI_DISABLED");
  });

  it("modelo que não existe ou está desligado não vira padrão; campo de outra fase é 400", async () => {
    const put = (body: object) =>
      call("PUT", "/api/ai/settings", { cookie: team.owner.cookie, body });
    expect(await codeOf(await put({ defaultModelId: randomUUID() }))).toBe("AI_MODEL_UNAVAILABLE");
    expect((await put({ deleteEnabled: true })).status).toBe(400);
    expect((await put({ termsVersion: "x" })).status).toBe(400);
  });
});

describe("aviso da pessoa", () => {
  it("sem aceitar, não conversa; versão velha é recusada; aceitar duas vezes não falha", async () => {
    const person = await createUser(owner);
    await addMember(owner, team.tenantId, person, "member");
    const provider = script([{ text: "oi" }]);

    const refused = await send(person.cookie, randomUUID());
    expect(refused.status).toBe(403);
    expect(await codeOf(refused)).toBe("AI_NOTICE_REQUIRED");
    expect(provider.calls).toHaveLength(0);

    const old = await call("POST", "/api/ai/notice", { cookie: person.cookie, body: { version: "2000-01" } });
    expect(old.status).toBe(409);
    await acceptNotice(person.cookie);
    await acceptNotice(person.cookie);
    expect((await send(person.cookie, randomUUID())).status).toBe(200);
  });
});

describe("organização em somente leitura", () => {
  it("lê, apaga, para e desliga; não pergunta, não edita e não liga", async () => {
    script([{ text: "guardada" }]);
    const id = randomUUID();
    const cookie = team.member.cookie;
    await chunksOf(await send(cookie, id));
    await settledThread(cookie, id);

    const mode = (value: string) =>
      asPlatform(owner, (tx) => tx`update organization set access_mode = ${value} where id = ${team.tenantId}`);
    await mode("read_only");
    try {
      expect((await threadOf(cookie, id)).messages).toHaveLength(2);
      expect((await call("GET", "/api/ai/threads", { cookie })).status).toBe(200);

      const closed = [
        send(cookie, id),
        call("PATCH", `/api/ai/threads/${id}`, { cookie, body: { title: "x" } }),
        call("POST", "/api/ai/notice", { cookie, body: { version: "x" } }),
        call("PUT", "/api/ai/settings", { cookie: team.owner.cookie, body: { instructions: "x" } }),
        // O prefixo não abre nada: só os três caminhos exatos.
        call("DELETE", `/api/ai/threads/${id}/stop`, { cookie }),
        call("POST", `/api/ai/threads/${id}/outra`, { cookie, body: {} }),
      ];
      for (const response of await Promise.all(closed)) expect(response.status).not.toBe(200);
      expect(await codeOf(await send(cookie, id))).toBe("TENANT_READ_ONLY");

      expect((await call("POST", `/api/ai/threads/${id}/stop`, { cookie })).status).toBe(200);
      expect((await call("DELETE", `/api/ai/threads/${id}`, { cookie })).status).toBe(200);
      const off = await call("POST", "/api/ai/settings/disable", { cookie: team.owner.cookie });
      expect(off.status).toBe(200);
    } finally {
      await mode("full");
    }
    expect((await settingsOf(team.owner.cookie)).enabled).toBe(false);
    await enableChat(team.owner.cookie);
  });
});
