import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { MeResponse } from "@/lib/auth/types";
import type {
  AdminChatSettings,
  AiChatConfig,
  AiThreadDetail,
  AiThreadList,
} from "@/lib/schemas/ai-chat";
import {
  type ChatTenant,
  type Chunk,
  chatEnv,
  chatTenant,
  chunksOf,
  codeOf,
  defaultTestModel,
  endChat,
  insertModel,
  PASSWORD,
  script,
  send as sendInApp,
  settledThread,
  textIn,
} from "./ai-chat-helpers";
import { currentDefaultModel, overrideEnv, removeTenants } from "./ai-helpers";
import {
  asPlatform,
  makePlatformUser,
  restoreSettings,
  type SavedSettings,
  saveSettings,
} from "./billing-helpers";
import { enableTwoFactor, totpCode, type TwoFactorSetup } from "./security-helpers";
import { addMember, call, connectOwner, type TestUser } from "./tenant-helpers";

/**
 * O assistente da administração (AC6): só o proprietário, com 2FA e o interruptor ligado; só consulta, e
 * só a plataforma; e nada dele aparece no `/app`, nem o contrário.
 */

const BASE = "/api/admin/ai";
const PLATFORM_TOOLS = [
  "ler_resumo_da_plataforma",
  "listar_organizacoes",
  "ler_organizacao_da_plataforma",
  "listar_planos",
  "listar_usuarios_da_plataforma",
  "ler_usuario_da_plataforma",
];

let owner: postgres.Sql;
let saved: SavedSettings;
let previousDefault: string | null;
let restoreEnv = () => {};
/** O proprietário da plataforma, que também é da equipe de uma organização com o chat ligado. */
let boss: TestUser;
let setup: TwoFactorSetup;
let team: ChatTenant;
let on: unknown;

const setPerson = (id: string, { role = "platform_owner", twoFactor = true } = {}) =>
  owner`update "user" set role = ${role}, two_factor_enabled = ${twoFactor}, banned = false where id = ${id}`;

const setSwitch = (value: unknown) =>
  owner`
    insert into platform_setting (key, value) values ('ai_chat', ${owner.json(value as never)})
    on conflict (key) do update set value = excluded.value
  `;
const clearSwitch = () => owner`delete from platform_setting where key = 'ai_chat'`;

const send = (cookie: string, threadId: string, text = "Olá", extra: object = {}) =>
  call("POST", `${BASE}/chat`, {
    cookie,
    body: { threadId, kind: "message", message: { text }, ...extra },
  });

const threadsOf = async (cookie: string, base = BASE) =>
  ((await (await call("GET", `${base}/threads`, { cookie })).json()) as AiThreadList).threads.map(
    ({ id }) => id,
  );

const detail = (cookie: string, id: string, base = BASE) =>
  call("GET", `${base}/threads/${id}`, { cookie });

async function settled(cookie: string, id: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const thread = (await (await detail(cookie, id)).json()) as AiThreadDetail;
    if (!thread.activeTurn) return thread;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("o turno não terminou");
}

async function newBoss() {
  const person = await makePlatformUser(owner, "platform_owner");
  await setPerson(person.id);
  return person;
}

async function acceptNotice(cookie: string, base = BASE) {
  const config = (await (await call("GET", `${base}/config`, { cookie })).json()) as AiChatConfig;
  const response = await call("POST", `${base}/notice`, {
    cookie,
    body: { version: config.notice.version },
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

const rowOf = async (id: string) => {
  const [row] = await asPlatform(
    owner,
    (tx) => tx`select scope, tenant_id, user_id from ai_thread where id = ${id}`,
  );
  return row;
};
const usageOf = (id: string) =>
  asPlatform(
    owner,
    (tx) => tx`select tenant_id, user_id, surface, key_origin from ai_usage where thread_id = ${id}`,
  );

type Provider = ReturnType<typeof script>;
const offered = (provider: Provider, turn = 0) =>
  (provider.calls[turn]?.options.tools ?? []).map(({ name }) => name);
const prompt = (provider: Provider, turn = 0) =>
  JSON.stringify(provider.calls[turn]?.options.prompt);

const anyId = randomUUID();
const conversation: [string, string][] = [
  ["GET", `${BASE}/config`],
  ["POST", `${BASE}/notice`],
  ["GET", `${BASE}/threads`],
  ["GET", `${BASE}/threads/${anyId}`],
  ["PATCH", `${BASE}/threads/${anyId}`],
  ["DELETE", `${BASE}/threads/${anyId}`],
  ["POST", `${BASE}/threads/${anyId}/stop`],
  ["POST", `${BASE}/chat`],
];
const settingsRoutes: [string, string][] = [
  ["GET", `${BASE}/settings`],
  ["PUT", `${BASE}/settings`],
];

const request = ([method, path]: [string, string], cookie?: string) =>
  call(method, path, { cookie, body: method === "GET" || method === "DELETE" ? undefined : {} });

async function allRefuse(routes: [string, string][], cookie: string | undefined, status: number, code?: string) {
  for (const route of routes) {
    const response = await request(route, cookie);
    expect(response.status, route.join(" ")).toBe(status);
    if (code) expect(await codeOf(response), route.join(" ")).toBe(code);
  }
}

beforeAll(async () => {
  owner = connectOwner();
  saved = await saveSettings(owner);
  previousDefault = await currentDefaultModel();
  await endChat(null);
  await defaultTestModel({ capabilities: ["tools"] });
  restoreEnv = chatEnv();
  script([]);
  await clearSwitch();
  team = await chatTenant(owner);
  boss = team.owner;
  await owner`update "user" set role = 'platform_owner' where id = ${boss.id}`;
  setup = await enableTwoFactor(boss);
}, 60_000);

beforeEach(async () => {
  await setPerson(boss.id);
  if (on) await setSwitch(on);
});

afterAll(async () => {
  restoreEnv();
  await endChat(previousDefault);
  await restoreSettings(owner, saved);
  await removeTenants(owner, [team.tenantId]);
  await owner.end();
});

describe("o interruptor", () => {
  const put = (body: object, cookie = boss.cookie) => call("PUT", `${BASE}/settings`, { cookie, body });
  const settingsOf = async () =>
    (await (await call("GET", `${BASE}/settings`, { cookie: boss.cookie })).json()) as AdminChatSettings;
  const adminChat = async (cookie = boss.cookie) =>
    ((await (await call("GET", "/api/me", { cookie })).json()) as MeResponse).ai?.adminChat;

  it("nasce desligado; ligar pede 2FA, termo e identidade; o aceite fica na auditoria", async () => {
    const { terms, ...rest } = await settingsOf();
    expect(rest).toEqual({ enabled: false, twoFactorEnabled: true, configured: true });
    expect(terms.acceptedVersion).toBeNull();
    expect(await adminChat()).toEqual({ enabled: false, manage: true });
    await allRefuse(conversation, boss.cookie, 403, "AI_DISABLED");

    const identity = { password: PASSWORD, totp: totpCode(setup.totpURI) };
    const acceptTerms = terms.version;
    for (const [body, code] of [
      [{ enabled: true, identity }, "AI_TERMS_REQUIRED"],
      [{ enabled: true, identity, acceptTerms: "2026-12.2" }, "AI_TERMS_REQUIRED"],
      [{ enabled: true, acceptTerms }, "IDENTITY_REQUIRED"],
      [{ enabled: true, acceptTerms, identity: { password: PASSWORD } }, "INVALID_CREDENTIALS"],
    ] as const) {
      expect(await codeOf(await put(body)), JSON.stringify(Object.keys(body))).toBe(code);
    }
    await setPerson(boss.id, { twoFactor: false });
    expect(await codeOf(await put({ enabled: true, acceptTerms, identity }))).toBe("PLATFORM_2FA_REQUIRED");
    await setPerson(boss.id);
    expect((await settingsOf()).enabled).toBe(false);

    const saved = await put({ enabled: true, acceptTerms, identity });
    expect(saved.status, await saved.clone().text()).toBe(200);
    expect(await saved.json()).toMatchObject({ enabled: true, terms: { acceptedVersion: terms.version } });
    expect(await adminChat()).toEqual({ enabled: true, manage: true });

    const [row] = await owner`select value from platform_setting where key = 'ai_chat'`;
    expect(row?.value).toMatchObject({ adminEnabled: true, acceptedBy: boss.id });
    on = row?.value;
    const audit = await asPlatform(
      owner,
      (tx) => tx`select action, tenant_id, actor_type, metadata from audit_log
        where actor_id = ${boss.id} and target_id = 'platform' order by action`,
    );
    expect(audit).toEqual([
      { action: "ai.platform_setting_updated", tenant_id: null, actor_type: "platform", metadata: { enabled: true } },
      { action: "ai.terms_accepted", tenant_id: null, actor_type: "platform", metadata: { version: terms.version } },
    ]);
  });

  it("desligar não pede nada e fecha a conversa na hora; o aceite fica registrado", async () => {
    expect((await put({ enabled: false })).status).toBe(200);
    await allRefuse(conversation, boss.cookie, 403, "AI_DISABLED");
    const [row] = await owner`select value from platform_setting where key = 'ai_chat'`;
    expect(row?.value).toEqual({ ...(on as object), adminEnabled: false });
  });

  it("valor de outro formato ou termo antigo é desligado", async () => {
    for (const value of [
      true,
      "true",
      [],
      { ...(on as object), adminEnabled: "true" },
      { ...(on as object), termsVersion: "plataforma-2000-01" },
      { adminEnabled: true },
    ]) {
      await setSwitch(value);
      const response = await call("GET", `${BASE}/config`, { cookie: boss.cookie });
      expect(await codeOf(response), JSON.stringify(value)).toBe("AI_DISABLED");
    }
    await clearSwitch();
    expect((await call("GET", `${BASE}/config`, { cookie: boss.cookie })).status).toBe(403);
  });

  it("não é uma configuração comum: PATCH /api/admin/settings não o alcança", async () => {
    await clearSwitch();
    await call("PATCH", "/api/admin/settings", {
      cookie: boss.cookie,
      body: { ai_chat: on, aiChat: on },
    });
    expect(await owner`select 1 from platform_setting where key = 'ai_chat'`).toHaveLength(0);
  });
});

describe("quem não entra", () => {
  const everything = [...settingsRoutes, ...conversation];

  it("sem sessão é 401; membro, owner de organização e suporte são 403", async () => {
    await allRefuse(everything, undefined, 401);
    const support = await makePlatformUser(owner, "platform_support");
    await setPerson(support.id, { role: "platform_support" });
    for (const cookie of [team.member.cookie, support.cookie]) await allRefuse(everything, cookie, 403);
    await setPerson(boss.id, { role: "user" });
    await allRefuse(everything, boss.cookie, 403);
  });

  it("sem 2FA não conversa, também fora de produção, e o botão some", async () => {
    await setPerson(boss.id, { twoFactor: false });
    await allRefuse(conversation, boss.cookie, 403, "PLATFORM_2FA_REQUIRED");
    const me = (await (await call("GET", "/api/me", { cookie: boss.cookie })).json()) as MeResponse;
    expect(me.ai?.adminChat).toEqual({ enabled: false, manage: true });
  });

  it("durante a personificação nada abre, nem o interruptor", async () => {
    const person = await newBoss();
    await owner`
      update session set impersonated_by = ${boss.id},
        impersonation_expires_at = now() + interval '1 hour'
      where user_id = ${person.id}
    `;
    await allRefuse(everything, person.cookie, 403, "IMPERSONATION_BLOCKED");
  });

  it("módulo desligado: 404 em tudo, e o resto de /api/admin/ai segue", async () => {
    const restore = overrideEnv({ AI_CHAT_ENABLED: false });
    try {
      await allRefuse(everything, boss.cookie, 404);
    } finally {
      restore();
    }
    expect((await call("GET", `${BASE}/models`, { cookie: boss.cookie })).status).toBe(200);
  });

  it("pedido de outra origem é recusado", async () => {
    const response = await call("POST", `${BASE}/chat`, {
      cookie: boss.cookie,
      body: {},
      origin: "https://outro.exemplo",
    });
    expect(response.status).toBe(403);
  });
});

describe("a conversa", () => {
  it("pede o aviso próprio: o aceite do /app não vale aqui", async () => {
    script([]);
    const id = randomUUID();
    expect(await codeOf(await send(boss.cookie, id))).toBe("AI_NOTICE_REQUIRED");
    expect(await rowOf(id)).toBeUndefined();
    const old = await call("POST", `${BASE}/notice`, { cookie: boss.cookie, body: { version: "2026-12.2" } });
    expect(await codeOf(old)).toBe("AI_STALE_NOTICE");
    await acceptNotice(boss.cookie);
    const config = (await (await call("GET", `${BASE}/config`, { cookie: boss.cookie })).json()) as AiChatConfig;
    expect(config).toMatchObject({ usage: null, areas: [], readOnly: false, notice: { accepted: true } });
  });

  it("lista as organizações pelo conjunto da plataforma, com a chave dela e sem gastar cota", async () => {
    const used = async () =>
      ((await (await call("GET", "/api/ai/config", { cookie: boss.cookie })).json()) as AiChatConfig).usage;
    const before = await used();
    const provider = script([
      { text: "Vou ver.", tools: [{ name: "listar_organizacoes", input: { busca: "Clínica Teste" } }] },
      { text: "São estas." },
    ]);
    const id = randomUUID();
    const chunks = await chunksOf(await send(boss.cookie, id, "liste as organizações"));

    expect(textIn(chunks)).toBe("Vou ver.São estas.");
    expect(offered(provider).sort()).toEqual([...PLATFORM_TOOLS].sort());
    expect(prompt(provider)).toContain("administração da plataforma");
    expect(prompt(provider)).not.toContain("Áreas ligadas");
    expect(prompt(provider, 1)).toContain(team.tenantId);

    const { messages } = await settled(boss.cookie, id);
    expect(messages.map(({ role, status }) => [role, status])).toEqual([
      ["user", "complete"],
      ["assistant", "complete"],
    ]);
    expect(await rowOf(id)).toEqual({ scope: "platform", tenant_id: null, user_id: boss.id });
    const usage = await usageOf(id);
    expect(usage.length).toBeGreaterThan(0);
    for (const row of usage) {
      expect(row).toEqual({ tenant_id: null, user_id: boss.id, surface: "admin", key_origin: "platform" });
    }
    expect(await used()).toEqual(before);

    const calls = await asPlatform(
      owner,
      (tx) => tx`select via, tenant_id, tool, outcome from tool_call where via_id = ${id}`,
    );
    expect(calls).toEqual([
      { via: "assistant", tenant_id: null, tool: "listar_organizacoes", outcome: "ok" },
    ]);
    const activity = await call("GET", "/api/ai/activity", { cookie: boss.cookie });
    expect(await activity.text()).not.toContain("organizações");
  });

  it("não tem como suspender: nenhuma ferramenta escreve, e a de organização não existe aqui", async () => {
    const provider = script([
      {
        tools: [
          { name: "suspender_organizacao", input: { id: team.tenantId } },
          { name: "buscar_clientes", input: {} },
          { name: "listar_equipe", input: {} },
        ],
      },
      { text: "Isso é feito na tela." },
    ]);
    const id = randomUUID();
    await chunksOf(await send(boss.cookie, id, "suspenda a organização"));
    await settled(boss.cookie, id);

    expect(prompt(provider)).toContain("você não suspende");
    const calls = await asPlatform(owner, (tx) => tx`select 1 from tool_call where via_id = ${id}`);
    expect(calls).toHaveLength(0);
  });

  it("o corpo é fechado: anexo, tela e agente são 400", async () => {
    for (const extra of [
      { screen: { kind: "customer", id: anyId } },
      { agentId: anyId },
      { tenantId: team.tenantId },
      { message: { text: "oi", attachments: [{ fileId: anyId }] } },
    ]) {
      expect((await send(boss.cookie, randomUUID(), "oi", extra)).status, JSON.stringify(extra)).toBe(400);
    }
    expect((await call("POST", `${BASE}/threads/${anyId}/attachments`, { cookie: boss.cookie, body: {} })).status).toBe(404);
  });

  it("modelo sem ferramentas só conversa, e as instruções dizem isso", async () => {
    const plain = await insertModel({ capabilities: [], label: "Só conversa" });
    const provider = script([{ text: "oi" }, { text: "tchau" }]);
    const id = randomUUID();
    await chunksOf(await send(boss.cookie, id));
    await settled(boss.cookie, id);
    const changed = await call("PATCH", `${BASE}/threads/${id}`, {
      cookie: boss.cookie,
      body: { modelId: plain.id },
    });
    expect(changed.status).toBe(200);
    await chunksOf(await send(boss.cookie, id, "de novo"));
    expect(offered(provider, 1)).toEqual([]);
    expect(prompt(provider, 1)).toContain("não tem ferramentas");
  });

  it("o teto de gasto do dia da plataforma vale aqui", async () => {
    script([{ text: "não chega" }]);
    const restore = overrideEnv({ AI_DAILY_BUDGET_USD: 0 } as Parameters<typeof overrideEnv>[0]);
    try {
      const response = await send(boss.cookie, randomUUID());
      const code = response.status === 200 ? (await response.text()).match(/AI_\w+/)?.[0] : await codeOf(response);
      expect(code).toBe("AI_BUDGET_REACHED");
    } finally {
      restore();
    }
  });
});

describe("o turno em curso relê a autoridade", () => {
  it.each<[string, (person: TestUser) => Promise<unknown>]>([
    ["2FA desligado", ({ id }) => setPerson(id, { twoFactor: false })],
    ["papel perdido", ({ id }) => setPerson(id, { role: "platform_support" })],
    ["conta banida", ({ id }) => owner`update "user" set banned = true where id = ${id}`],
    ["sessão encerrada", ({ id }) => owner`delete from session where user_id = ${id}`],
    ["interruptor desligado", () => setSwitch({ ...(on as object), adminEnabled: false })],
  ])("%s no meio da resposta: a consulta não roda", async (_name, lose) => {
    const person = await newBoss();
    await acceptNotice(person.cookie);
    const provider = script([
      { text: "um dois três", delayMs: 150, tools: [{ name: "ler_resumo_da_plataforma", input: {} }] },
      { text: "não deveria chegar" },
    ]);
    const id = randomUUID();
    const response = await send(person.cookie, id);
    expect(response.status, await (response.status === 200 ? "" : response.clone().text())).toBe(200);
    await lose(person);
    const chunks: Chunk[] = await chunksOf(response);

    expect(textIn(chunks)).not.toContain("não deveria");
    expect(provider.calls).toHaveLength(1);
    const calls = await asPlatform(owner, (tx) => tx`select outcome from tool_call where via_id = ${id}`);
    expect(calls.filter(({ outcome }) => outcome === "ok")).toHaveLength(0);
  });
});

describe("o /admin e o /app não se veem", () => {
  let here: string;
  let there: string;
  beforeAll(async () => {
    await setPerson(boss.id);
    await setSwitch(on);
    const provider = script([{ text: "da plataforma" }, { text: "da organização" }]);
    here = randomUUID();
    there = randomUUID();
    await chunksOf(await send(boss.cookie, here, "segredo do admin"));
    await settled(boss.cookie, here);
    await chunksOf(await sendInApp(boss.cookie, there, "segredo da organização"));
    await settledThread(boss.cookie, there);
    // O turno da organização nunca recebe o conjunto da plataforma, nem sendo do proprietário dela.
    expect(offered(provider, 1).filter((name) => PLATFORM_TOOLS.includes(name))).toEqual([]);
  });

  it("cada lista tem só as suas", async () => {
    const admin = await threadsOf(boss.cookie);
    const app = await threadsOf(boss.cookie, "/api/ai");
    expect(admin).toContain(here);
    expect(admin).not.toContain(there);
    expect(app).toContain(there);
    expect(app).not.toContain(here);
  });

  it("ler, renomear, parar, apagar e continuar pelo outro lado é 404, e nada muda", async () => {
    script([{ text: "não" }, { text: "não" }]);
    for (const [base, id, write] of [
      [BASE, there, send],
      ["/api/ai", here, sendInApp],
    ] as const) {
      const cookie = boss.cookie;
      const answers = [
        await detail(cookie, id, base),
        await call("PATCH", `${base}/threads/${id}`, { cookie, body: { title: "trocado" } }),
        await call("DELETE", `${base}/threads/${id}`, { cookie }),
        await write(cookie, id, "invasão"),
      ];
      expect(answers.map(({ status }) => status), base).toEqual([404, 404, 404, 404]);
      const stop = await call("POST", `${base}/threads/${id}/stop`, { cookie });
      expect(stop.status === 404 || !((await stop.json()) as { stopped: boolean }).stopped).toBe(true);
    }
    for (const id of [here, there]) {
      const [row] = await asPlatform(
        owner,
        (tx) => tx`select title, (select count(*)::int from ai_message where thread_id = ${id}) as messages
          from ai_thread where id = ${id}`,
      );
      expect(row?.messages).toBe(2);
      expect(row?.title).not.toBe("trocado");
    }
  });

  it("outro proprietário não lê a conversa", async () => {
    const other = await newBoss();
    expect(await threadsOf(other.cookie)).toEqual([]);
    expect((await detail(other.cookie, here)).status).toBe(404);
  });

  it("apagar funciona do lado certo", async () => {
    expect((await call("DELETE", `${BASE}/threads/${here}`, { cookie: boss.cookie })).status).toBe(200);
    expect(await rowOf(here)).toBeUndefined();
    expect(await rowOf(there)).toMatchObject({ scope: "tenant" });
  });
});

describe("mais de uma pessoa", () => {
  it("sair da equipe da organização não apaga as conversas do /admin", async () => {
    const person = await newBoss();
    await addMember(owner, team.tenantId, person, "member");
    await acceptNotice(person.cookie);
    script([{ text: "oi" }]);
    const id = randomUUID();
    await chunksOf(await send(person.cookie, id));
    await settled(person.cookie, id);
    const [row] = await owner`
      select id from member where user_id = ${person.id} and organization_id = ${team.tenantId}
    `;
    const removed = await call("DELETE", `/api/team/members/${row?.id}`, { cookie: boss.cookie });
    expect(removed.status, await removed.clone().text()).toBe(200);
    expect(await rowOf(id)).toMatchObject({ scope: "platform", user_id: person.id });
  });

  it("o limite por minuto é um só, no /app e no /admin", async () => {
    // Pessoa nova: o contador do minuto é dela.
    const person = await newBoss();
    await addMember(owner, team.tenantId, person, "member");
    await acceptNotice(person.cookie);
    await acceptNotice(person.cookie, "/api/ai");
    const restore = overrideEnv({ AI_RATE_PER_MIN: 1 });
    try {
      script([{ text: "a" }, { text: "b" }]);
      const first = await sendInApp(person.cookie, randomUUID());
      expect(first.status).toBe(200);
      await chunksOf(first);
      const second = await send(person.cookie, randomUUID());
      expect(second.status).toBe(429);
      expect(await codeOf(second)).toBe("AI_RATE_LIMITED");
    } finally {
      restore();
    }
  });
});
