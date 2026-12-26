import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { aiChatModule } from "@/api/ai-chat";
import { api } from "@/api/app";
import { withPlatformScope } from "@/db/rls";
import { customer as customerTable } from "@/db/schema";
import { ASSISTANT_NOT_ALLOWED, runAs, type ToolPrincipal } from "@/lib/auth/principal";
import { createMemoryProvider } from "@/lib/email/providers/memory";
import { setEmailProviderForTests } from "@/lib/email/send";
import { customerMessagesToday } from "@/lib/ai/usage-store";
import { eraseAiData } from "@/lib/lgpd/ai-data";
import { buildExportFiles } from "@/lib/lgpd/export";
import type { AiChatConfig, AiThreadDetail, AiThreadList } from "@/lib/schemas/ai-chat";
import {
  type ChatTenant,
  chatEnv,
  chatTenant,
  chunksOf,
  codeOf,
  defaultTestModel,
  enableChat,
  endChat,
  insertModel,
  PASSWORD,
  script,
  settingsOf,
  textIn,
} from "./ai-chat-helpers";
import { currentDefaultModel, overrideEnv, removeTenants } from "./ai-helpers";
import { asPlatform } from "./billing-helpers";
import { makeCustomerPhonePending } from "./phone-helpers";
import { cleanUpPortal, createCustomer, inviteAndEnter } from "./portal-helpers";
import { call, connectOwner } from "./tenant-helpers";

/**
 * O assistente do cliente (AC8): só quem é cliente ativo, só a própria ficha, com os limites do owner e
 * sem nenhum caminho até outro cliente, outra organização ou a equipe.
 */

// O texto do aviso espera a aprovação do proprietário, e até lá ninguém liga o portal. Aqui vale como
// aprovado; `approved.value = false` prova o estado de fábrica.
const approved = vi.hoisted(() => ({ value: true }));
vi.mock("@/lib/ai-chat/terms", async (original) => ({
  ...(await original<object>()),
  portalNoticeApproved: () => approved.value,
}));

// O freio das gravações da configuração (5 por minuto) tem o próprio teste; aqui ele só atrapalharia.
vi.mock("@/api/rate-limit", async (original) => {
  const real = await original<typeof import("@/api/rate-limit")>();
  return {
    ...real,
    rateLimit: (options: Parameters<typeof real.rateLimit>[0]) =>
      real.rateLimit({ ...options, limit: options.name === "ai-settings" ? 1000 : options.limit }),
  };
});

const BASE = "/api/portal/ai";
const DOCUMENT = "12345678909";
const mail = createMemoryProvider();
const anyId = randomUUID();

type Client = { customerId: string; portalUserId: string; email: string; cookie: string };

let owner: postgres.Sql;
let previousDefault: string | null;
let restoreEnv = () => {};
let team: ChatTenant;
let other: ChatTenant;
let ana: Client;
let bia: Client;
/** Cliente de outra organização. */
let caio: Client;

async function clientOf(tenant: ChatTenant, name: string): Promise<Client> {
  const { id, email } = await createCustomer(tenant.owner, { name });
  const cookie = await inviteAndEnter(tenant.owner, mail, id, email);
  const [row] = await asPlatform(
    owner,
    (tx) => tx`select portal_user_id from customer where id = ${id}`,
  );
  return { customerId: id, portalUserId: row?.portal_user_id as string, email, cookie };
}

const save = (body: object, tenant = team) =>
  call("PUT", "/api/ai/settings", { cookie: tenant.owner.cookie, body });
const enablePortal = async (changes: object = {}, tenant = team) => {
  const response = await save(
    { portalEnabled: true, identity: { password: PASSWORD }, ...changes },
    tenant,
  );
  expect(response.status, await response.clone().text()).toBe(200);
};

const configOf = async (cookie: string) =>
  (await (await call("GET", `${BASE}/config`, { cookie })).json()) as AiChatConfig;

async function accept(cookie: string) {
  const { notice } = await configOf(cookie);
  const response = await call("POST", `${BASE}/notice`, { cookie, body: { version: notice.version } });
  expect(response.status, await response.clone().text()).toBe(200);
}

const send = (cookie: string, threadId: string = randomUUID(), text = "Olá", extra: object = {}) =>
  call("POST", `${BASE}/chat`, {
    cookie,
    body: { threadId, kind: "message", message: { text }, ...extra },
  });

const detail = (cookie: string, id: string, base = BASE) =>
  call("GET", `${base}/threads/${id}`, { cookie });
const idsOf = async (cookie: string, base = BASE) =>
  ((await (await call("GET", `${base}/threads`, { cookie })).json()) as AiThreadList).threads.map(
    ({ id }) => id,
  );

async function settled(cookie: string, id: string) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const thread = (await (await detail(cookie, id)).json()) as AiThreadDetail;
    if (!thread.activeTurn) return thread;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("o turno não terminou");
}

/** Um turno inteiro. Devolve a conversa. */
async function talk(client: Client, text = "Olá", id: string = randomUUID()) {
  const response = await send(client.cookie, id, text);
  expect(response.status, await response.clone().text()).toBe(200);
  const chunks = await chunksOf(response);
  return { id, chunks, thread: await settled(client.cookie, id) };
}

const sql = <T extends object>(run: (tx: postgres.TransactionSql) => Promise<unknown>) =>
  asPlatform(owner, run) as unknown as Promise<T[]>;
const resetUsage = () =>
  sql((tx) => tx`delete from ai_usage where tenant_id in (${team.tenantId}, ${other.tenantId})`);
const monthOf = async (tenantId = team.tenantId) => {
  const [row] = await sql<{ messages: number; portal_messages: number }>(
    (tx) => tx`select messages, portal_messages from ai_usage_month where tenant_id = ${tenantId}`,
  );
  return row ?? { messages: 0, portal_messages: 0 };
};
const setCustomer = (id: string, values: Partial<typeof customerTable.$inferInsert>) =>
  withPlatformScope("teste", (tx) =>
    tx.update(customerTable).set(values).where(eq(customerTable.id, id)),
  );

const conversation: [string, string][] = [
  ["GET", `${BASE}/config`],
  ["POST", `${BASE}/notice`],
  ["GET", `${BASE}/threads`],
  ["GET", `${BASE}/threads/${anyId}`],
  ["DELETE", `${BASE}/threads/${anyId}`],
  ["POST", `${BASE}/threads/${anyId}/stop`],
  ["POST", `${BASE}/chat`],
];
async function allRefuse(cookie: string | undefined, status: number, code?: string) {
  for (const [method, path] of conversation) {
    const body = method === "GET" || method === "DELETE" ? undefined : {};
    const response = await call(method, path, { cookie, body });
    expect(response.status, `${method} ${path}`).toBe(status);
    if (code) expect(await codeOf(response), `${method} ${path}`).toBe(code);
  }
}

const principalOf = (client: Client, changes: Partial<ToolPrincipal> = {}): ToolPrincipal => ({
  via: "assistant",
  viaId: anyId,
  budgetKey: `portal:${client.portalUserId}:${team.tenantId}`,
  userId: null,
  portal: { portalUserId: client.portalUserId, customerId: client.customerId },
  scope: "portal",
  tenantId: team.tenantId,
  ...changes,
});
/** Como o despachante chama: em processo, sem cookie. */
const as = (who: ToolPrincipal, method: string, path: string, body?: object) =>
  runAs(who, () =>
    api.request(path, {
      method,
      headers: body ? { "Content-Type": "application/json" } : {},
      body: body && JSON.stringify(body),
    }),
  );

beforeAll(async () => {
  owner = connectOwner();
  setEmailProviderForTests(mail);
  previousDefault = await currentDefaultModel();
  await endChat(null);
  await defaultTestModel({ capabilities: ["tools"], portalAllowed: true });
  restoreEnv = chatEnv();
  script([]);
  team = await chatTenant(owner);
  other = await chatTenant(owner);
  ana = await clientOf(team, "Ana Cliente");
  bia = await clientOf(team, "Bia Cliente");
  caio = await clientOf(other, "Caio de Fora");
  await setCustomer(ana.customerId, { document: DOCUMENT });
  await enablePortal();
  await enablePortal({}, other);
  for (const { cookie } of [ana, bia, caio]) await accept(cookie);
}, 60_000);

beforeEach(async () => {
  approved.value = true;
  await resetUsage();
});

afterAll(async () => {
  restoreEnv();
  setEmailProviderForTests(undefined);
  await endChat(previousDefault);
  await cleanUpPortal(owner);
  await removeTenants(owner, [team.tenantId, other.tenantId]);
  await owner.end();
});

describe("ligar o portal", () => {
  it("pede a senha, e desligar não; desligado é 404 em tudo e some de /me", async () => {
    const offered = async () =>
      ((await (await call("GET", "/api/portal/me", { cookie: ana.cookie })).json()) as {
        ai?: { enabled: boolean };
      }).ai;
    expect(await offered()).toEqual({ enabled: true });

    expect((await save({ portalEnabled: false })).status).toBe(200);
    try {
      await allRefuse(ana.cookie, 404);
      expect(await offered()).toEqual({ enabled: false });
      expect(await codeOf(await save({ portalEnabled: true }))).toBe("IDENTITY_REQUIRED");
      expect((await settingsOf(team.owner.cookie)).portalEnabled).toBe(false);
      // A outra organização não é afetada.
      expect((await call("GET", `${BASE}/config`, { cookie: caio.cookie })).status).toBe(200);
    } finally {
      await enablePortal();
    }
  });

  it("sem o aviso aprovado, ninguém liga, e o que estava ligado não abre", async () => {
    approved.value = false;
    await allRefuse(ana.cookie, 404);
    const settings = await settingsOf(team.owner.cookie);
    expect(settings.portal).toBeNull();
    await save({ portalEnabled: false });
    const refused = await save({ portalEnabled: true, identity: { password: PASSWORD } });
    expect([refused.status, await codeOf(refused)]).toEqual([409, "AI_PORTAL_UNAVAILABLE"]);
    approved.value = true;
    await enablePortal();
  });

  it("com o assistente da organização desligado, o do portal também fecha", async () => {
    expect((await call("POST", "/api/ai/settings/disable", { cookie: team.owner.cookie, body: {} })).status).toBe(200);
    try {
      await allRefuse(ana.cookie, 404);
    } finally {
      await enableChat(team.owner.cookie);
      await enablePortal();
    }
    expect((await call("GET", `${BASE}/config`, { cookie: ana.cookie })).status).toBe(200);
  });

  it("falha do assistente não derruba o portal: só some do menu", async () => {
    if (!aiChatModule) throw new Error("sem o módulo do assistente");
    const broken = vi.spyOn(aiChatModule, "portalInfo").mockRejectedValueOnce(new Error("x"));
    const response = await call("GET", "/api/portal/me", { cookie: ana.cookie });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ ai: { enabled: false }, active: { id: team.tenantId } });
    expect(broken).toHaveBeenCalledOnce();
    broken.mockRestore();
  });

  it("módulo desligado: 404, e /me não fala do assistente", async () => {
    const restore = overrideEnv({ AI_CHAT_ENABLED: false });
    try {
      await allRefuse(ana.cookie, 404);
      const me = (await (await call("GET", "/api/portal/me", { cookie: ana.cookie })).json()) as object;
      expect(me).not.toHaveProperty("ai");
    } finally {
      restore();
    }
  });

  it("só o owner configura, e o modelo tem de ser dos liberados para o portal", async () => {
    const member = await call("PUT", "/api/ai/settings", {
      cookie: team.member.cookie,
      body: { portalDailyPerCustomer: 5 },
    });
    expect(member.status).toBe(403);
    const appOnly = await insertModel({ portalAllowed: false, label: "Só da equipe" });
    expect((await save({ portalModelId: appOnly.id })).status).toBeGreaterThanOrEqual(400);
    const { portal } = await settingsOf(team.owner.cookie);
    expect(portal?.models.map(({ id }) => id)).not.toContain(appOnly.id);
    for (const body of [
      { portalDailyPerCustomer: 0 },
      { portalDailyPerCustomer: 201 },
      { portalMonthlyCap: -1 },
      { portalInstructions: "x".repeat(4001) },
    ]) {
      expect((await save(body)).status, JSON.stringify(Object.keys(body))).toBe(400);
    }
  });
});

describe("quem entra", () => {
  it("sem sessão do portal é 401, e o cookie da equipe não vale", async () => {
    await allRefuse(undefined, 401);
    await allRefuse(team.owner.cookie, 401);
  });

  it("o cookie do portal não abre o assistente da equipe nem o do admin", async () => {
    for (const path of ["/api/ai/threads", "/api/ai/config", "/api/admin/ai/threads"]) {
      expect((await call("GET", path, { cookie: ana.cookie })).status, path).toBe(401);
    }
  });

  it("cliente bloqueado, e-mail não confirmado e telefone pendente ficam de fora", async () => {
    await setCustomer(bia.customerId, { status: "blocked" });
    await allRefuse(bia.cookie, 403);
    await setCustomer(bia.customerId, { status: "active" });

    await owner`update portal_user set email_verified = false where id = ${bia.portalUserId}`;
    await allRefuse(bia.cookie, 403);
    await owner`update portal_user set email_verified = true where id = ${bia.portalUserId}`;

    const restore = overrideEnv({ PHONE_VERIFICATION_REQUIRED: true });
    try {
      await makeCustomerPhonePending(bia.customerId);
      await allRefuse(bia.cookie, 403, "PHONE_UNVERIFIED");
    } finally {
      restore();
    }
    expect((await call("GET", `${BASE}/config`, { cookie: bia.cookie })).status).toBe(200);
  });

  it("pede o aviso próprio, com o nome da organização, e outra versão não serve", async () => {
    const novo = await clientOf(team, "Davi Novo");
    script([]);
    expect(await codeOf(await send(novo.cookie))).toBe("AI_NOTICE_REQUIRED");
    const { notice } = await configOf(novo.cookie);
    expect(notice.accepted).toBe(false);
    expect(JSON.stringify(notice)).toContain("Clínica Teste");
    const old = await call("POST", `${BASE}/notice`, { cookie: novo.cookie, body: { version: "2026-12.2" } });
    expect(await codeOf(old)).toBe("AI_STALE_NOTICE");
    await accept(novo.cookie);
    expect((await configOf(novo.cookie)).notice.accepted).toBe(true);
  });

  it("pedido de outra origem é recusado", async () => {
    const response = await call("POST", `${BASE}/chat`, {
      cookie: ana.cookie,
      body: {},
      origin: "https://outro.exemplo",
    });
    expect(response.status).toBe(403);
  });

  it("a configuração não conta ao cliente nada de dentro da organização", async () => {
    expect(await configOf(ana.cookie)).toMatchObject({
      models: [],
      modelChoiceEnabled: false,
      keyRefused: false,
      areas: [],
      canManage: false,
      defaultModel: { ownKey: false },
      usage: { used: 0 },
    });
  });
});

describe("o principal de portal", () => {
  it("lê só a própria ficha, e só por GET", async () => {
    const mine = await as(principalOf(ana), "GET", "/api/portal/customer");
    expect(mine.status).toBe(200);
    expect(await mine.json()).toMatchObject({ customer: { email: ana.email } });

    for (const [method, path] of [
      ["GET", "/api/portal/me"],
      ["GET", "/api/portal/tenants"],
      ["GET", `${BASE}/threads`],
      ["GET", `${BASE}/config`],
      ["POST", "/api/portal/customer"],
      ["PATCH", "/api/portal/me"],
      ["POST", "/api/portal/active-tenant"],
      ["POST", "/api/portal/me/deletion"],
      ["POST", `${BASE}/chat`],
    ] as const) {
      const response = await as(principalOf(ana), method, path, method === "GET" ? undefined : {});
      expect(response.status, `${method} ${path}`).toBeGreaterThanOrEqual(401);
      expect(response.status, `${method} ${path}`).toBeLessThan(500);
    }
    const refused = await as(principalOf(ana), "GET", "/api/portal/me");
    expect([refused.status, await codeOf(refused)]).toEqual([403, ASSISTANT_NOT_ALLOWED.code]);
  });

  it("não passa em nenhuma rota da equipe nem da plataforma", async () => {
    for (const path of ["/api/me", "/api/customers", `/api/customers/${bia.customerId}`, "/api/tenant", "/api/ai/threads", "/api/admin/tenants"]) {
      expect((await as(principalOf(ana), "GET", path)).status, path).toBe(401);
      // Nem quando ele se diz também da equipe.
      const forged = principalOf(ana, { userId: team.owner.id });
      expect((await as(forged, "GET", path)).status, path).toBe(401);
    }
  });

  it("ficha que não é a da conta, outra organização e principal da equipe são recusados", async () => {
    const path = "/api/portal/customer";
    const swapped = { portalUserId: ana.portalUserId, customerId: bia.customerId };
    for (const [name, who] of [
      ["ficha alheia", principalOf(ana, { portal: swapped })],
      ["outra organização", principalOf(ana, { tenantId: other.tenantId })],
      ["conta que não existe", principalOf(ana, { portal: { ...swapped, portalUserId: randomUUID() } })],
      ["sem a parte do portal", principalOf(ana, { portal: undefined })],
      ["da equipe", principalOf(ana, { scope: "tenant", userId: team.owner.id, portal: undefined })],
      ["da plataforma", principalOf(ana, { scope: "platform", tenantId: null, userId: team.owner.id })],
    ] as const) {
      const response = await as(who, "GET", path);
      expect([401, 403], name).toContain(response.status);
      expect(await response.text(), name).not.toContain("@");
    }
  });

  it("passa pelas mesmas barreiras do cookie", async () => {
    const read = () => as(principalOf(bia), "GET", "/api/portal/customer");
    expect((await read()).status).toBe(200);

    await setCustomer(bia.customerId, { status: "blocked" });
    expect((await read()).status).toBe(403);
    await setCustomer(bia.customerId, { status: "active" });

    await owner`update portal_user set email_verified = false where id = ${bia.portalUserId}`;
    expect((await read()).status).toBe(403);
    await owner`update portal_user set email_verified = true where id = ${bia.portalUserId}`;

    const restore = overrideEnv({ PHONE_VERIFICATION_REQUIRED: true });
    try {
      await makeCustomerPhonePending(bia.customerId);
      expect(await codeOf(await read())).toBe("PHONE_UNVERIFIED");
    } finally {
      restore();
    }
    expect((await read()).status).toBe(200);
  });
});

describe("a conversa", () => {
  it("consulta a própria ficha; o documento inteiro não vai ao provedor nem fica gravado", async () => {
    const provider = script([
      { text: "Vou ver.", tools: [{ name: "contexto_do_portal" }, { name: "ler_meu_cadastro" }] },
      { text: "É isto." },
    ]);
    const { id, chunks, thread } = await talk(ana, "quais dados meus vocês têm?");
    expect(textIn(chunks)).toBe("Vou ver.É isto.");
    expect(thread.messages.map(({ status }) => status)).toEqual(["complete", "complete"]);

    const offered = provider.calls[0]?.options.tools?.map(({ name }) => name).sort();
    expect(offered).toEqual(["contexto_do_portal", "ler_meu_cadastro"]);
    const sent = JSON.stringify(provider.calls.map(({ options }) => options.prompt));
    expect(sent).toContain(ana.email);
    expect(sent).not.toContain(DOCUMENT);
    expect(sent).not.toContain("123.456.789-09");
    for (const secret of [bia.email, bia.customerId, caio.email]) expect(sent).not.toContain(secret);

    const stored = await sql<{ parts: unknown }>(
      (tx) => tx`select m.* from ai_message m where m.thread_id = ${id}`,
    );
    expect(stored.length).toBe(2);
    expect(JSON.stringify(stored)).not.toContain(DOCUMENT);
    expect(JSON.stringify(chunks) + JSON.stringify(thread)).not.toContain(DOCUMENT);

    const [row] = await sql((tx) => tx`
      select scope, tenant_id, user_id, portal_user_id, customer_id from ai_thread where id = ${id}`);
    expect(row).toEqual({
      scope: "portal",
      tenant_id: team.tenantId,
      user_id: null,
      portal_user_id: ana.portalUserId,
      customer_id: ana.customerId,
    });
    const calls = await sql((tx) => tx`
      select via, tenant_id, tool, outcome from tool_call where via_id = ${id} order by tool`);
    expect(calls).toEqual(
      ["contexto_do_portal", "ler_meu_cadastro"].map((tool) => ({
        via: "assistant",
        tenant_id: team.tenantId,
        tool,
        outcome: "ok",
      })),
    );
    const usage = await sql((tx) => tx`
      select surface, user_id, customer_id from ai_usage where thread_id = ${id}`);
    expect(usage.length).toBeGreaterThan(0);
    for (const line of usage) {
      expect(line).toEqual({ surface: "portal", user_id: null, customer_id: ana.customerId });
    }
  });

  it("o modelo não alcança ferramenta da equipe nem a ficha de outro", async () => {
    const provider = script([
      {
        tools: [
          { name: "buscar_clientes", input: { busca: "Bia" } },
          { name: "listar_organizacoes", input: {} },
          { name: "ler_meu_cadastro", input: { id: bia.customerId } },
        ],
      },
      { text: "Só vejo o seu cadastro." },
    ]);
    const { id } = await talk(ana, "me mostre a ficha da Bia");
    expect(JSON.stringify(provider.calls.map(({ options }) => options.prompt))).not.toContain(bia.email);
    const tools = await sql<{ tool: string }>((tx) => tx`select tool from tool_call where via_id = ${id}`);
    for (const { tool } of tools) expect(tool).toBe("ler_meu_cadastro");
  });

  it("é só do cliente: outro cliente, outra organização e a equipe recebem 404 ou nada", async () => {
    script([{ text: "oi" }]);
    const { id } = await talk(ana, "assunto-reservado");
    expect(await idsOf(ana.cookie)).toContain(id);

    for (const { cookie } of [bia, caio]) {
      expect(await idsOf(cookie)).not.toContain(id);
      expect((await detail(cookie, id)).status).toBe(404);
      expect((await call("DELETE", `${BASE}/threads/${id}`, { cookie })).status).toBe(404);
      expect((await call("POST", `${BASE}/threads/${id}/stop`, { cookie, body: {} })).status).toBe(404);
      expect((await send(cookie, id)).status).toBe(404);
    }
    for (const { cookie } of [team.owner, team.member]) {
      expect(await idsOf(cookie, "/api/ai")).not.toContain(id);
      expect((await detail(cookie, id, "/api/ai")).status).toBe(404);
      expect((await call("DELETE", `/api/ai/threads/${id}`, { cookie })).status).toBe(404);
    }
    for (const path of ["/api/ai/activity", "/api/ai/usage", "/api/ai/settings"]) {
      const body = await (await call("GET", path, { cookie: team.owner.cookie })).text();
      expect(body, path).not.toContain("assunto-reservado");
      expect(body, path).not.toContain(id);
      expect(body, path).not.toContain("Ana Cliente");
    }
    expect((await detail(ana.cookie, id)).status).toBe(200);
  });

  it("a conversa da equipe não abre no portal", async () => {
    script([{ text: "oi" }]);
    const id = randomUUID();
    const response = await call("POST", "/api/ai/chat", {
      cookie: team.owner.cookie,
      body: { threadId: id, kind: "message", message: { text: "Olá" } },
    });
    await chunksOf(response);
    expect((await detail(ana.cookie, id)).status).toBe(404);
    expect((await send(ana.cookie, id)).status).toBe(404);
  });

  it("o corpo é fechado e não há troca de modelo, anexo nem renomear", async () => {
    for (const extra of [
      { screen: { kind: "customer", id: anyId } },
      { agentId: anyId },
      { modelId: anyId },
      { tenantId: other.tenantId },
      { customerId: bia.customerId },
      { message: { text: "oi", attachments: [{ fileId: anyId }] } },
    ]) {
      expect((await send(ana.cookie, anyId, "oi", extra)).status, JSON.stringify(extra)).toBe(400);
    }
    for (const [method, path] of [
      ["PATCH", `${BASE}/threads/${anyId}`],
      ["POST", `${BASE}/threads/${anyId}/attachments`],
      ["GET", `${BASE}/settings`],
      ["GET", `${BASE}/usage`],
    ] as const) {
      const response = await call(method, path, { cookie: ana.cookie, body: method === "GET" ? undefined : {} });
      expect(response.status, `${method} ${path}`).toBe(404);
    }
  });

  it("as instruções do owner vão ao modelo, e não à tela", async () => {
    await save({ portalInstructions: "Atendemos das 9h às 18h." });
    const provider = script([{ text: "oi" }]);
    const { chunks } = await talk(ana);
    expect(JSON.stringify(provider.calls[0]?.options.prompt)).toContain("Atendemos das 9h às 18h.");
    expect(JSON.stringify(chunks) + JSON.stringify(await configOf(ana.cookie))).not.toContain("9h às 18h");
  });

  it("modelo sem ferramentas só conversa", async () => {
    const plain = await insertModel({ capabilities: [], portalAllowed: true, label: "Só conversa" });
    expect((await save({ portalModelId: plain.id })).status).toBe(200);
    try {
      const provider = script([{ text: "oi" }]);
      await talk(ana);
      expect(provider.calls[0]?.options.tools ?? []).toEqual([]);
    } finally {
      await save({ portalModelId: null });
    }
  });

  it("o motivo de dentro da organização não chega ao cliente", async () => {
    script([]);
    const restore = overrideEnv({ AI_OPENROUTER_API_KEY: undefined, AI_DAILY_BUDGET_USD: 0 } as Parameters<typeof overrideEnv>[0]);
    try {
      const response = await send(ana.cookie);
      const text = await response.clone().text();
      expect(text).toContain("AI_PORTAL_UNAVAILABLE");
      expect(text).not.toMatch(/AI_NO_KEY|AI_BUDGET_REACHED|plataforma/i);
    } finally {
      restore();
    }
  });
});

describe("no meio do turno", () => {
  const slow = () =>
    script([
      { text: "um dois três quatro", tools: [{ name: "ler_meu_cadastro" }], delayMs: 150 },
      { text: "não chega aqui" },
    ]);

  async function interrupted(change: () => Promise<unknown>, undo: () => Promise<unknown>) {
    const provider = slow();
    const id = randomUUID();
    const response = await send(bia.cookie, id, "leia");
    expect(response.status).toBe(200);
    await vi.waitFor(() => expect(provider.calls.length).toBe(1), { timeout: 5_000 });
    try {
      await change();
      await chunksOf(response);
    } finally {
      await undo();
    }
    expect(provider.calls.length).toBe(1);
    const { messages } = await settled(bia.cookie, id);
    expect(messages.at(-1)?.status).not.toBe("complete");
    expect(JSON.stringify(messages)).not.toContain("não chega aqui");
  }

  it("cliente bloqueado: o turno para e a ficha não é lida", () =>
    interrupted(
      () => setCustomer(bia.customerId, { status: "blocked" }),
      () => setCustomer(bia.customerId, { status: "active" }),
    ));

  it("portal desligado pelo owner: o turno para", () =>
    interrupted(
      async () => save({ portalEnabled: false }),
      () => enablePortal(),
    ));

  it("uma resposta por vez, por cliente; o outro cliente conversa", async () => {
    script([{ text: "um dois três quatro cinco", delayMs: 150 }, { text: "oi" }]);
    const id = randomUUID();
    const first = await send(bia.cookie, id);
    expect(first.status).toBe(200);
    const second = await send(bia.cookie);
    expect(second.status).toBeGreaterThanOrEqual(409);
    expect((await send(ana.cookie)).status).toBe(200);
    expect((await call("POST", `${BASE}/threads/${id}/stop`, { cookie: bia.cookie, body: {} })).status).toBeLessThan(300);
    await chunksOf(first);
    await settled(bia.cookie, id);
  });
});

describe("limites", () => {
  it("o limite do dia vale por cliente, também em pedidos ao mesmo tempo, e a recusa não gasta nada", async () => {
    await save({ portalDailyPerCustomer: 2 });
    try {
      script([{ text: "um" }, { text: "dois" }, { text: "da Bia" }]);
      await talk(ana);
      expect((await configOf(ana.cookie)).usage).toEqual({ used: 1, limit: 2 });

      const answers = await Promise.all([send(ana.cookie), send(ana.cookie), send(ana.cookie)]);
      await Promise.all(answers.map((answer) => answer.clone().text()));
      expect(answers.filter(({ status }) => status === 200)).toHaveLength(1);

      const before = await monthOf();
      const refused = await send(ana.cookie);
      expect([refused.status, await codeOf(refused)]).toEqual([429, "AI_PORTAL_DAILY_LIMIT"]);
      expect(await monthOf()).toEqual(before);
      expect((await configOf(ana.cookie)).usage).toEqual({ used: 2, limit: 2 });
      await talk(bia);
    } finally {
      await save({ portalDailyPerCustomer: 20 });
    }
  });

  it("o dia do limite é o de Brasília", async () => {
    script([{ text: "um" }]);
    await talk(ana);
    // 20h30 de 1º de janeiro em Brasília.
    await sql(
      (tx) => tx`update ai_usage set created_at = '2030-01-01T23:30:00Z' where customer_id = ${ana.customerId}`,
    );
    const at = (now: string) =>
      withPlatformScope("teste", (tx) => customerMessagesToday(tx, ana.customerId, new Date(now)));
    expect(await at("2030-01-02T01:00:00Z")).toBe(1);
    expect(await at("2030-01-02T02:59:59Z")).toBe(1);
    expect(await at("2030-01-02T03:00:00Z")).toBe(0);
  });

  it("a recusa do modelo gasta a mensagem do dia, e as vagas do mês voltam", async () => {
    script([
      {
        throws: Object.assign(new Error("x"), {
          name: "AI_APICallError",
          statusCode: 403,
          responseBody: '{"error":{"message":"Input was flagged by moderation"}}',
        }),
      },
    ]);
    const before = await monthOf();
    const response = await send(ana.cookie);
    expect(await codeOf(response)).toBe("AI_REFUSED");
    await vi.waitFor(async () => expect(await monthOf()).toEqual(before), { timeout: 10_000 });
    expect((await configOf(ana.cookie)).usage?.used).toBe(1);
  });

  it("apagar a conversa não devolve a mensagem do dia", async () => {
    script([{ text: "um" }]);
    const { id } = await talk(ana);
    expect((await call("DELETE", `${BASE}/threads/${id}`, { cookie: ana.cookie })).status).toBeLessThan(300);
    expect((await detail(ana.cookie, id)).status).toBe(404);
    expect((await configOf(ana.cookie)).usage?.used).toBe(1);
  });

  it("o teto do mês é da organização inteira, e o owner vê só a contagem", async () => {
    const { portal_messages: used } = await monthOf();
    await save({ portalMonthlyCap: used + 1 });
    try {
      script([{ text: "um" }, { text: "dois" }]);
      const answers = await Promise.all([send(ana.cookie), send(bia.cookie)]);
      await Promise.all(answers.map((answer) => answer.clone().text()));
      expect(answers.filter(({ status }) => status === 200)).toHaveLength(1);
      const refused = answers.find(({ status }) => status !== 200);
      expect(refused && (await codeOf(refused))).toBe("AI_PORTAL_UNAVAILABLE");
      expect((await monthOf()).portal_messages).toBe(used + 1);

      const usage = (await (await call("GET", "/api/ai/usage", { cookie: team.owner.cookie })).json()) as {
        portal: unknown;
      };
      expect(usage.portal).toEqual({ used: used + 1, cap: used + 1 });
    } finally {
      await save({ portalMonthlyCap: null });
    }
  });

  it("falha do provedor devolve as duas vagas", async () => {
    script([{ throws: Object.assign(new Error("x"), { name: "AI_APICallError", statusCode: 503 }) }]);
    const before = await monthOf();
    const response = await send(ana.cookie);
    await response.text();
    await vi.waitFor(async () => expect(await monthOf()).toEqual(before), { timeout: 10_000 });
  });

  it("a mensagem do cliente gasta também a cota do plano", async () => {
    const before = await monthOf();
    script([{ text: "um" }]);
    await talk(ana);
    expect(await monthOf()).toEqual({
      messages: before.messages + 1,
      portal_messages: before.portal_messages + 1,
    });
  });
});

describe("somente leitura e LGPD", () => {
  it("em somente leitura o cliente lê, para e apaga; não pergunta nem aceita o aviso", async () => {
    script([{ text: "um" }]);
    const { id } = await talk(ana);
    const { cookie } = ana;
    const mode = (value: string) =>
      sql((tx) => tx`update organization set access_mode = ${value} where id = ${team.tenantId}`);
    await mode("read_only");
    try {
      expect((await configOf(cookie)).readOnly).toBe(true);
      expect(await codeOf(await send(cookie, id))).toBe("TENANT_READ_ONLY");
      const notice = await call("POST", `${BASE}/notice`, { cookie, body: { version: "x" } });
      expect(await codeOf(notice)).toBe("TENANT_READ_ONLY");
      // O prefixo não abre nada: só os caminhos exatos.
      expect((await call("DELETE", `${BASE}/threads/${id}/stop`, { cookie })).status).not.toBe(200);
      expect((await detail(cookie, id)).status).toBe(200);
      expect((await call("POST", `${BASE}/threads/${id}/stop`, { cookie })).status).toBe(200);
      expect((await call("DELETE", `${BASE}/threads/${id}`, { cookie })).status).toBe(200);
    } finally {
      await mode("full");
    }
  });

  it("a exportação do cliente traz as conversas dele, e só elas", async () => {
    script([{ text: "resposta à Ana" }, { text: "resposta à Bia" }]);
    await talk(ana, "pergunta-da-ana");
    await talk(bia, "pergunta-da-bia");
    const files = await buildExportFiles({ type: "portal_user", id: ana.portalUserId });
    const file = files.find(({ name }) => name === "conversas-com-o-assistente.json");
    const content = String(file?.data);
    expect(content).toContain("pergunta-da-ana");
    expect(content).toContain("resposta à Ana");
    expect(content).not.toContain("pergunta-da-bia");
    expect(content).not.toContain(DOCUMENT);
  });

  it("excluir a ficha apaga as conversas e solta o uso da pessoa; o outro cliente fica inteiro", async () => {
    const eva = await clientOf(team, "Eva de Saída");
    await accept(eva.cookie);
    script([{ text: "oi" }, { text: "oi" }]);
    const gone = await talk(eva, "pergunta-da-eva");
    const kept = await talk(bia);
    const removed = await call("DELETE", `/api/customers/${eva.customerId}`, { cookie: team.owner.cookie });
    expect(removed.status).toBeLessThan(300);

    const left = await sql<{ id: string }>(
      (tx) => tx`select id from ai_thread where id in (${gone.id}, ${kept.id})`,
    );
    expect(left.map(({ id }) => id)).toEqual([kept.id]);
    expect(await sql((tx) => tx`select 1 from ai_message where thread_id = ${gone.id}`)).toHaveLength(0);
    const [usage] = await sql(
      (tx) => tx`select customer_id, portal_user_id from ai_usage where thread_id = ${gone.id}`,
    );
    expect(usage).toEqual({ customer_id: null, portal_user_id: null });
    expect((await call("GET", `${BASE}/threads`, { cookie: eva.cookie })).status).toBeGreaterThanOrEqual(401);
  });

  it("excluir a conta do portal apaga as conversas e o aceite do aviso", async () => {
    const eva = await clientOf(team, "Eva da Conta");
    await accept(eva.cookie);
    script([{ text: "oi" }]);
    const { id } = await talk(eva);
    await withPlatformScope("teste", (tx) => eraseAiData(tx, { portalUserId: eva.portalUserId }));
    expect(await sql((tx) => tx`select 1 from ai_thread where id = ${id}`)).toHaveLength(0);
    expect(
      await sql((tx) => tx`select 1 from ai_notice_acceptance where portal_user_id = ${eva.portalUserId}`),
    ).toHaveLength(0);
  });
});
