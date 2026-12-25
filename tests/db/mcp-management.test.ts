import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api } from "@/api/app";
import { runAs } from "@/lib/auth/principal";
import { MCP_TERMS_VERSION } from "@/lib/mcp/terms";
import { makePlatformUser } from "./billing-helpers";
import {
  answer,
  asOwner,
  assistantWorld,
  authorizeRequest,
  CHATGPT,
  CLAUDE,
  CLAUDE_CODE,
  connect,
  connectionById,
  contextOf,
  dropPlans,
  enableAssistants,
  fakeTransport,
  givePlan,
  grantsOf,
  mcp,
  memberOf,
  RESOURCE,
  signedRequest,
  type World,
} from "./mcp-helpers";
import {
  addMember,
  call,
  cleanUp,
  connectOwner,
  createTenant,
  createUser,
  type TestUser,
} from "./tenant-helpers";

/** Quem vê, muda e revoga cada conexão: a pessoa, o owner e o proprietário da plataforma. */

const PASSWORD = "Senha-forte-123";

let owner: postgres.Sql;
let platformOwner: TestUser;
let support: TestUser;

beforeAll(async () => {
  owner = connectOwner();
  await fakeTransport();
  platformOwner = await makePlatformUser(owner, "platform_owner");
  support = await makePlatformUser(owner, "platform_support");
});

afterAll(async () => {
  await cleanUp(owner);
  await dropPlans(owner);
  await owner.end();
});

type ApiErrorBody = { code?: string; error: string };

const json = async <T>(response: Response, status = 200) => {
  expect(response.status, await response.clone().text()).toBe(status);
  return (await response.json()) as T;
};

const codeOf = async (response: Response, status: number) =>
  (await json<ApiErrorBody>(response, status)).code;

/** Sessão de suporte, como fica no banco depois de "entrar como" (`impersonation.test.ts`). */
const impersonated = (userId: string) =>
  owner`
    update session set impersonated_by = ${support.id},
      impersonation_expires_at = now() + interval '1 hour'
    where user_id = ${userId}
  `;

const setRole = (tenantId: string, userId: string, role: string) =>
  owner`update member set role = ${role} where organization_id = ${tenantId} and user_id = ${userId}`;

const setAccessMode = (tenantId: string, mode: string) =>
  owner`update organization set access_mode = ${mode} where id = ${tenantId}`;

/** Como o despachante de ferramentas chamará: em processo, em nome da pessoa. */
const asAssistant = (world: World, method: string, path: string, body?: unknown) =>
  runAs(
    {
      via: "mcp",
      viaId: "conexao-de-teste",
      budgetKey: "conexao-de-teste",
      userId: world.person.id,
      scope: "tenant",
      tenantId: world.tenant.id,
    },
    () =>
      api.request(path, {
        method,
        // Sem o tipo, o `csrfGuard` recusaria um `DELETE` antes das guardas que o teste olha.
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
  );

type RequestView = {
  app: {
    name: string;
    documentHost: string | null;
    returnHost: string;
    loopback: boolean;
    selfRegistered: boolean;
  };
  organizations: {
    id: string;
    name: string;
    ceiling: { write: boolean; delete: boolean; sets: string[] };
  }[];
  terms: { version: string; title: string; paragraphs: string[] };
};

const authorizationPath = (signed: string) =>
  `/api/me/assistants/authorization?request=${encodeURIComponent(signed)}`;

type MineItem = {
  id: string;
  appName: string;
  appHost: string;
  canWrite: boolean;
  canRequestDelete: boolean;
  sets: string[];
  lastUsedAt: string | null;
  createdAt: string;
};
type Mine = { address: string; status: "on" | "off" | "plan"; items: MineItem[] };

type TeamPage = {
  items: (MineItem & { personName: string })[];
  total: number;
  page: number;
  pageSize: number;
};

const mine = async (cookie: string) =>
  json<Mine>(await call("GET", "/api/me/assistants/connections", { cookie }));

const statusOf = async (connectionId: string) => {
  const row = await connectionById(owner, connectionId);
  return [row?.status, row?.revoked_reason];
};

/** Organização com o owner e mais um membro, cada um com uma conexão. */
async function team() {
  const world = await assistantWorld(owner);
  const { person: colleague } = await memberOf(owner, world.tenant.id);
  const own = await connect(CLAUDE, world.person.cookie, { tenantId: world.tenant.id });
  const theirs = await connect(CLAUDE, colleague.cookie, { tenantId: world.tenant.id });
  return { world, colleague, own, theirs };
}

describe("GET /api/me/assistants/authorization", () => {
  let person: TestUser;
  let tenants: Record<string, string>;

  beforeAll(async () => {
    person = await createUser(owner);
    // Uma organização de outra pessoa para cada caso: cada conta cria só uma no plano de teste.
    const create = async (name: string) => {
      const { tenant } = await assistantWorld(owner, name);
      await addMember(owner, tenant.id, person, "member");
      return tenant.id;
    };
    tenants = {
      aberta: await create("Aberta"),
      desligada: await create("Desligada"),
      semPermissao: await create("Sem permissão"),
      semPlano: await create("Sem o recurso no plano"),
      somenteLeitura: await create("Somente leitura"),
      exige2fa: await create("Exige 2FA"),
    };
    for (const id of Object.values(tenants)) {
      await enableAssistants(owner, id, {
        write: true,
        sets: ["organizacao", "clientes"],
        // `clientes` sem o interruptor de dado pessoal não é oferecida.
        personalData: false,
      });
    }
    await enableAssistants(owner, tenants.desligada as string, { enabled: false });
    await setRole(tenants.semPermissao as string, person.id, "sem-permissao");
    await givePlan(owner, tenants.semPlano as string, { features: [] });
    await setAccessMode(tenants.somenteLeitura as string, "read_only");
    await owner`
      update organization set settings = '{"require_2fa": true}' where id = ${tenants.exige2fa as string}
    `;
    await call("POST", "/api/tenant/active", {
      cookie: person.cookie,
      body: { tenantId: tenants.aberta },
    });
  });

  it("sem sessão: 401", async () => {
    expect((await call("GET", authorizationPath("client_id=x"))).status).toBe(401);
  });

  it("mostra o aplicativo, o host conferido e só onde dá para conectar, sem dizer o motivo", async () => {
    const signed = await signedRequest(authorizeRequest(CLAUDE), person.cookie);
    const response = await call("GET", authorizationPath(signed), { cookie: person.cookie });
    expect(response.headers.get("cache-control")).toBe("no-store");
    const text = await response.clone().text();
    const view = await json<RequestView>(response);

    expect(view.app).toEqual({
      name: "Claude",
      documentHost: "claude.ai",
      returnHost: "claude.ai",
      loopback: false,
      selfRegistered: false,
    });
    expect(view.organizations).toEqual([
      {
        id: tenants.aberta,
        name: "Aberta",
        ceiling: { write: true, delete: false, sets: ["organizacao"] },
      },
    ]);
    expect(view.terms.version).toBe(MCP_TERMS_VERSION);
    expect(view.terms.paragraphs.length).toBeGreaterThan(0);
    for (const hidden of ["Desligada", "Sem permissão", "Sem o recurso", "Somente leitura"]) {
      expect(text).not.toContain(hidden);
    }
  });

  it("programa no próprio computador aparece como loopback", async () => {
    const signed = await signedRequest(authorizeRequest(CLAUDE_CODE), person.cookie);
    const view = await json<RequestView>(
      await call("GET", authorizationPath(signed), { cookie: person.cookie }),
    );
    expect(view.app).toMatchObject({ loopback: true, documentHost: "claude.ai" });
    expect(view.app.returnHost).toMatch(/^localhost/);
  });

  it("pedido adulterado, sem assinatura ou ausente: 400, sem revelar nada", async () => {
    const signed = await signedRequest(authorizeRequest(CLAUDE), person.cookie);
    const forged = new URLSearchParams(signed);
    forged.set("redirect_uri", "https://atacante.example/callback");

    for (const path of [
      authorizationPath(forged.toString()),
      authorizationPath(authorizeRequest(CLAUDE).query.toString()),
    ]) {
      const response = await call("GET", path, { cookie: person.cookie });
      expect(await codeOf(response, 400)).toBe("ASSISTANT_REQUEST_INVALID");
    }
    expect(
      (await call("GET", "/api/me/assistants/authorization", { cookie: person.cookie })).status,
    ).toBe(400);
  });

  it("abrir a tela não consome o pedido nem cria conexão", async () => {
    const signed = await signedRequest(authorizeRequest(CLAUDE), person.cookie);
    for (let index = 0; index < 2; index += 1) {
      await json(await call("GET", authorizationPath(signed), { cookie: person.cookie }));
    }
    expect((await mine(person.cookie)).items).toEqual([]);

    const accepted = await answer(signed, person.cookie, { tenantId: tenants.aberta });
    expect(accepted.status, await accepted.clone().text()).toBe(200);
  });

  it("o suporte personificando não vê as organizações da pessoa", async () => {
    const other = await assistantWorld(owner);
    const signed = await signedRequest(authorizeRequest(CLAUDE), other.person.cookie);
    await impersonated(other.person.id);

    const response = await call("GET", authorizationPath(signed), { cookie: other.person.cookie });
    expect(await codeOf(response, 403)).toBe("IMPERSONATION_BLOCKED");
  });
});

describe("Minhas conexões", () => {
  it("/api/me diz que o módulo está ligado: é o que mostra o menu", async () => {
    const { person } = await assistantWorld(owner);
    const me = await json<{ modules: { mcp: boolean } }>(
      await call("GET", "/api/me", { cookie: person.cookie }),
    );
    expect(me.modules).toEqual({ mcp: true });
  });

  it("lista só as ativas da pessoa, na organização aberta, com o endereço do MCP", async () => {
    const { world, own } = await team();
    const second = await assistantWorld(owner);
    await addMember(owner, second.tenant.id, world.person, "member");
    await connect(CHATGPT, world.person.cookie, { tenantId: second.tenant.id });
    // `addMember` deixou a segunda aberta: volta para a primeira.
    await call("POST", "/api/tenant/active", {
      cookie: world.person.cookie,
      body: { tenantId: world.tenant.id },
    });

    const view = await mine(world.person.cookie);

    expect(view.address).toBe(RESOURCE);
    expect(view.status).toBe("on");
    expect(view.items).toEqual([
      {
        id: own.connectionId,
        appName: "Claude",
        appHost: "claude.ai",
        canWrite: false,
        canRequestDelete: false,
        sets: ["basico"],
        lastUsedAt: null,
        createdAt: expect.any(String),
      },
    ]);
  });

  it("diz quando está desligado na organização ou fora do plano", async () => {
    const world = await assistantWorld(owner);
    await enableAssistants(owner, world.tenant.id, { enabled: false });
    expect((await mine(world.person.cookie)).status).toBe("off");

    await enableAssistants(owner, world.tenant.id);
    await givePlan(owner, world.tenant.id, { features: [] });
    expect((await mine(world.person.cookie)).status).toBe("plan");
  });

  it("revogar a própria: a chamada seguinte é recusada", async () => {
    const world = await assistantWorld(owner);
    const own = await connect(CLAUDE, world.person.cookie, { tenantId: world.tenant.id });
    await contextOf(own.tokens.access_token);

    const response = await call("DELETE", `/api/me/assistants/connections/${own.connectionId}`, {
      cookie: world.person.cookie,
    });

    expect(response.status).toBe(204);
    expect(await statusOf(own.connectionId)).toEqual(["revoked", "user"]);
    expect(await grantsOf(owner, own.connectionId)).toEqual({ refresh: 0, consent: 0 });
    expect((await mcp(own.tokens.access_token)).status).toBe(401);
    expect((await mine(world.person.cookie)).items).toEqual([]);
  });

  it("a de outra pessoa, a de outra organização e a que não existe: 404, e nada muda", async () => {
    const { world, colleague, own, theirs } = await team();
    const outsider = await assistantWorld(owner);
    const foreign = await connect(CLAUDE, outsider.person.cookie, {
      tenantId: outsider.tenant.id,
    });

    for (const [cookie, id] of [
      [world.person.cookie, theirs.connectionId],
      [colleague.cookie, own.connectionId],
      [world.person.cookie, foreign.connectionId],
      [world.person.cookie, randomUUID()],
      [world.person.cookie, "nao-e-uuid"],
    ] as const) {
      const response = await call("DELETE", `/api/me/assistants/connections/${id}`, { cookie });
      expect(response.status).toBe(404);
    }
    for (const id of [own.connectionId, theirs.connectionId, foreign.connectionId]) {
      expect(await statusOf(id)).toEqual(["active", null]);
    }
  });

  it("trocar a senha tira a conexão da lista", async () => {
    const world = await assistantWorld(owner);
    const own = await connect(CLAUDE, world.person.cookie, { tenantId: world.tenant.id });

    const changed = await call("POST", "/api/auth/change-password", {
      cookie: world.person.cookie,
      body: { currentPassword: PASSWORD, newPassword: "Outra-senha-456" },
    });
    expect(changed.status).toBe(200);

    expect(await statusOf(own.connectionId)).toEqual(["revoked", "password"]);
    expect((await mine(world.person.cookie)).items).toEqual([]);
  });

  it("sem assistant:connect: 403 para ver e para revogar", async () => {
    const { world, colleague, theirs } = await team();
    await setRole(world.tenant.id, colleague.id, "sem-permissao");

    for (const [method, path] of [
      ["GET", "/api/me/assistants/connections"],
      ["DELETE", `/api/me/assistants/connections/${theirs.connectionId}`],
    ] as const) {
      expect((await call(method, path, { cookie: colleague.cookie })).status).toBe(403);
    }
    expect(await statusOf(theirs.connectionId)).toEqual(["active", null]);
  });

  it("o suporte personificando lê, mas não revoga", async () => {
    const world = await assistantWorld(owner);
    const own = await connect(CLAUDE, world.person.cookie, { tenantId: world.tenant.id });
    await impersonated(world.person.id);

    expect((await mine(world.person.cookie)).items).toHaveLength(1);
    const response = await call("DELETE", `/api/me/assistants/connections/${own.connectionId}`, {
      cookie: world.person.cookie,
    });
    expect(await codeOf(response, 403)).toBe("IMPERSONATION_BLOCKED");
    expect(await statusOf(own.connectionId)).toEqual(["active", null]);
  });

  it("origem de outro site não revoga", async () => {
    const world = await assistantWorld(owner);
    const own = await connect(CLAUDE, world.person.cookie, { tenantId: world.tenant.id });

    const response = await call("DELETE", `/api/me/assistants/connections/${own.connectionId}`, {
      cookie: world.person.cookie,
      origin: "https://atacante.example",
    });

    expect(response.status).toBe(403);
    expect(await statusOf(own.connectionId)).toEqual(["active", null]);
  });
});

type SettingsView = {
  settings: {
    enabled: boolean;
    writeEnabled: boolean;
    deleteEnabled: boolean;
    sets: string[];
    personalDataEnabled: boolean;
    termsVersion: string | null;
    termsAcceptedAt: string | null;
  };
  terms: { version: string };
  sets: { id: string; label: string; personalData: boolean }[];
  planAllows: boolean;
};

const OFF = {
  enabled: false,
  writeEnabled: false,
  deleteEnabled: false,
  sets: [] as string[],
  personalDataEnabled: false,
};
const ON = { ...OFF, enabled: true };
const identity = { password: PASSWORD };

const put = (cookie: string, body: unknown) =>
  call("PUT", "/api/assistants/settings", { cookie, body });

async function freshOrganization() {
  const person = await createUser(owner);
  const tenant = await createTenant(person);
  return { person, tenant };
}

describe("configuração da organização", () => {
  it("só quem tem assistant:manage vê e muda", async () => {
    const { world, colleague, theirs } = await team();

    for (const [method, path, body] of [
      ["GET", "/api/assistants/settings", undefined],
      ["PUT", "/api/assistants/settings", OFF],
      ["GET", "/api/assistants/connections", undefined],
      ["DELETE", `/api/assistants/connections/${theirs.connectionId}`, undefined],
    ] as const) {
      const response = await call(method, path, { cookie: colleague.cookie, body });
      expect(response.status, `${method} ${path}`).toBe(403);
    }
    expect(await statusOf(theirs.connectionId)).toEqual(["active", null]);
    const view = await json<SettingsView>(
      await call("GET", "/api/assistants/settings", { cookie: world.person.cookie }),
    );
    expect(view.settings.enabled).toBe(true);
  });

  it("nasce desligada, com as áreas marcadas como de dado pessoal", async () => {
    const { person } = await freshOrganization();

    const view = await json<SettingsView>(
      await call("GET", "/api/assistants/settings", { cookie: person.cookie }),
    );

    expect(view.settings).toEqual({ ...OFF, termsVersion: null, termsAcceptedAt: null });
    expect(view.planAllows).toBe(true);
    expect(view.terms.version).toBe(MCP_TERMS_VERSION);
    expect(view.sets.map(({ id, personalData }) => [id, personalData])).toEqual([
      ["clientes", true],
      ["atendimento", true],
      ["organizacao", false],
      ["conhecimento", true],
    ]);
  });

  it("ligar pede o termo vigente e a senha, e fica registrado", async () => {
    const { person, tenant } = await freshOrganization();
    const accept = { ...ON, termsVersion: MCP_TERMS_VERSION };

    expect(await codeOf(await put(person.cookie, { ...ON, identity }), 400)).toBe(
      "ASSISTANT_TERMS_REQUIRED",
    );
    expect(
      await codeOf(await put(person.cookie, { ...ON, termsVersion: "2000-01", identity }), 409),
    ).toBe("TERMS_OUTDATED");
    expect(await codeOf(await put(person.cookie, accept), 403)).toBe("IDENTITY_REQUIRED");
    expect(
      await codeOf(
        await put(person.cookie, { ...accept, identity: { password: "errada-1234567" } }),
        403,
      ),
    ).toBe("INVALID_CREDENTIALS");

    const view = await json<SettingsView>(await put(person.cookie, { ...accept, identity }));
    expect(view.settings).toMatchObject({ enabled: true, termsVersion: MCP_TERMS_VERSION });

    const rows = await asOwner(owner, async (tx) => [
      ...(await tx<{ action: string; metadata: Record<string, unknown> }[]>`
        select action, metadata from audit_log
        where tenant_id = ${tenant.id} and action like 'mcp.%' order by action
      `),
    ]);
    expect(rows.map(({ action }) => action)).toEqual([
      "mcp.setting_updated",
      "mcp.terms_accepted",
    ]);
    expect(JSON.stringify(rows)).not.toContain(PASSWORD);
  });

  it("pedir exclusão e liberar dado de cliente pedem a senha; o resto do teto, não", async () => {
    const world = await assistantWorld(owner);
    const { cookie } = world.person;

    await json(await put(cookie, { ...ON, writeEnabled: true, sets: ["organizacao"] }));
    for (const widening of [{ deleteEnabled: true }, { personalDataEnabled: true }]) {
      expect(await codeOf(await put(cookie, { ...ON, ...widening }), 403)).toBe(
        "IDENTITY_REQUIRED",
      );
    }
    await json(
      await put(cookie, {
        ...ON,
        deleteEnabled: true,
        personalDataEnabled: true,
        sets: ["clientes"],
        identity,
      }),
    );
  });

  it("área com dado de cliente sem o interruptor é recusada, nunca aparada", async () => {
    const world = await assistantWorld(owner);

    const response = await put(world.person.cookie, { ...ON, sets: ["organizacao", "clientes"] });

    expect(await codeOf(response, 400)).toBe("ASSISTANT_SETS_NEED_PERSONAL_DATA");
    const view = await json<SettingsView>(
      await call("GET", "/api/assistants/settings", { cookie: world.person.cookie }),
    );
    expect(view.settings.sets).toEqual([]);
  });

  it("sem o recurso no plano não liga nem amplia, mas reduz e desliga", async () => {
    const world = await assistantWorld(owner);
    await enableAssistants(owner, world.tenant.id, { write: true });
    await givePlan(owner, world.tenant.id, { features: [] });

    expect(
      await codeOf(
        await put(world.person.cookie, { ...ON, writeEnabled: true, sets: ["organizacao"] }),
        403,
      ),
    ).toBe("FEATURE_NOT_IN_PLAN");
    await json(await put(world.person.cookie, ON));
    await json(await put(world.person.cookie, OFF));
    expect(await codeOf(await put(world.person.cookie, { ...ON, identity }), 403)).toBe(
      "FEATURE_NOT_IN_PLAN",
    );
  });

  it("reduzir o teto vale na chamada seguinte, sem revogar", async () => {
    const world = await assistantWorld(owner);
    await enableAssistants(owner, world.tenant.id, { write: true });
    const own = await connect(CLAUDE, world.person.cookie, {
      tenantId: world.tenant.id,
      writeEnabled: true,
    });
    expect((await mine(world.person.cookie)).items[0]?.canWrite).toBe(true);

    await json(await put(world.person.cookie, ON));

    expect((await mine(world.person.cookie)).items[0]?.canWrite).toBe(false);
    expect(await statusOf(own.connectionId)).toEqual(["active", null]);
  });

  it("desligar revoga todas as conexões da organização, e só dela", async () => {
    const { world, own, theirs } = await team();
    const outsider = await assistantWorld(owner);
    const foreign = await connect(CLAUDE, outsider.person.cookie, {
      tenantId: outsider.tenant.id,
    });

    await json(await put(world.person.cookie, OFF));

    for (const id of [own.connectionId, theirs.connectionId]) {
      expect(await statusOf(id)).toEqual(["revoked", "owner"]);
    }
    expect(await statusOf(foreign.connectionId)).toEqual(["active", null]);
    expect((await mcp(theirs.tokens.access_token)).status).toBe(401);
    expect((await mcp(foreign.tokens.access_token)).status).toBe(200);
  });

  it("o suporte personificando lê, mas não muda nem revoga", async () => {
    const { world, theirs } = await team();
    await impersonated(world.person.id);
    const { cookie } = world.person;

    await json(await call("GET", "/api/assistants/settings", { cookie }));
    await json(await call("GET", "/api/assistants/connections", { cookie }));
    expect(await codeOf(await put(cookie, OFF), 403)).toBe("IMPERSONATION_BLOCKED");
    const revoke = await call("DELETE", `/api/assistants/connections/${theirs.connectionId}`, {
      cookie,
    });
    expect(await codeOf(revoke, 403)).toBe("IMPERSONATION_BLOCKED");
    expect(await statusOf(theirs.connectionId)).toEqual(["active", null]);
  });
});

describe("conexões da equipe", () => {
  it("mostra a pessoa pelo nome, sem e-mail, só da própria organização", async () => {
    const { world, colleague } = await team();
    await owner`update "user" set name = 'Colega Silva' where id = ${colleague.id}`;
    const outsider = await assistantWorld(owner);
    await connect(CLAUDE, outsider.person.cookie, { tenantId: outsider.tenant.id });

    const response = await call("GET", "/api/assistants/connections", {
      cookie: world.person.cookie,
    });
    const text = await response.clone().text();
    const page = await json<TeamPage>(response);

    expect(page).toMatchObject({ total: 2, page: 1 });
    expect(page.items.map(({ personName }) => personName).sort()).toEqual([
      "Colega Silva",
      "Pessoa Teste",
    ]);
    expect(text).not.toContain("@");
    expect(text).not.toContain(outsider.person.id);
  });

  it("o owner revoga a de um colaborador; a de outra organização é 404", async () => {
    const { world, own, theirs } = await team();
    const outsider = await assistantWorld(owner);
    const foreign = await connect(CLAUDE, outsider.person.cookie, {
      tenantId: outsider.tenant.id,
    });
    const revoke = (id: string) =>
      call("DELETE", `/api/assistants/connections/${id}`, { cookie: world.person.cookie });

    expect((await revoke(foreign.connectionId)).status).toBe(404);
    expect((await revoke(randomUUID())).status).toBe(404);
    expect((await revoke(theirs.connectionId)).status).toBe(204);

    expect(await statusOf(theirs.connectionId)).toEqual(["revoked", "owner"]);
    expect(await statusOf(own.connectionId)).toEqual(["active", null]);
    expect(await statusOf(foreign.connectionId)).toEqual(["active", null]);
    expect((await mcp(theirs.tokens.access_token)).status).toBe(401);
    // Já revogada: não é mais alvo.
    expect((await revoke(theirs.connectionId)).status).toBe(404);
  });
});

type AdminView = {
  installation: { allowedClients: string[]; dcrOrigins: string[] };
  apps: { name: string; host: string; disabled: boolean }[];
  items: (MineItem & { tenantId: string; tenantName: string; personName: string })[];
  total: number;
  page: number;
  pageSize: number;
};

describe("/api/admin/assistants", () => {
  let world: World;
  let connectionId: string;
  let name: string;

  beforeAll(async () => {
    name = `Admin ${randomUUID()}`;
    world = await assistantWorld(owner, name);
    connectionId = (await connect(CLAUDE, world.person.cookie, { tenantId: world.tenant.id }))
      .connectionId;
  });

  const list = (cookie: string, search = name) =>
    call("GET", `/api/admin/assistants?q=${encodeURIComponent(search)}`, { cookie });

  it("a plataforma vê a instalação e as conexões por organização, sem e-mail", async () => {
    for (const viewer of [platformOwner, support]) {
      const response = await list(viewer.cookie);
      const text = await response.clone().text();
      const view = await json<AdminView>(response);

      expect(view.installation).toEqual({
        allowedClients: ["https://claude.ai", "https://chatgpt.com"],
        dcrOrigins: [],
      });
      expect(view.apps).toContainEqual({ name: "Claude", host: "claude.ai", disabled: false });
      expect(view.total).toBe(1);
      expect(view.items).toMatchObject([
        { id: connectionId, tenantId: world.tenant.id, tenantName: name, appName: "Claude" },
      ]);
      expect(text).not.toContain("@");
    }
  });

  it("o nome declarado pelo aplicativo chega limpo à lista", async () => {
    const clientId = `https://claude.ai/oauth/${randomUUID()}`;
    await owner`insert into oauth_client (id, client_id, name, redirect_uris)
      values (${randomUUID()}, ${clientId}, ${"  0 Claude\u202E\n oficial "}, ${["https://claude.ai/x"]})`;
    try {
      const view = await json<AdminView>(await list(platformOwner.cookie));

      expect(view.apps).toContainEqual({ name: "0 Claude oficial", host: "claude.ai", disabled: false });
    } finally {
      await owner`delete from oauth_client where client_id = ${clientId}`;
    }
  });

  it("quem é só de organização não entra", async () => {
    expect((await list(world.person.cookie)).status).toBe(403);
    const response = await call("DELETE", `/api/admin/assistants/connections/${connectionId}`, {
      cookie: world.person.cookie,
    });
    expect(response.status).toBe(403);
  });

  it("revogar é só do proprietário da plataforma", async () => {
    const path = `/api/admin/assistants/connections/${connectionId}`;

    expect((await call("DELETE", path, { cookie: support.cookie })).status).toBe(403);
    expect(await statusOf(connectionId)).toEqual(["active", null]);

    expect((await call("DELETE", path, { cookie: platformOwner.cookie })).status).toBe(204);
    expect(await statusOf(connectionId)).toEqual(["revoked", "platform"]);
    expect((await call("DELETE", path, { cookie: platformOwner.cookie })).status).toBe(404);

    const [row] = await asOwner(owner, async (tx) => [
      ...(await tx<{ actor_type: string; actor_id: string }[]>`
        select actor_type, actor_id from audit_log
        where target_id = ${connectionId} and action = 'mcp.connection_revoked'
      `),
    ]);
    expect(row).toEqual({ actor_type: "platform", actor_id: platformOwner.id });
  });
});

describe("assistente nenhum gerencia conexões", () => {
  it("toda rota de gestão recusa o principal", async () => {
    const world = await assistantWorld(owner);
    const own = await connect(CLAUDE, world.person.cookie, { tenantId: world.tenant.id });

    for (const [method, path, body] of [
      ["GET", "/api/me/assistants/authorization?request=x", undefined],
      ["GET", "/api/me/assistants/connections", undefined],
      ["DELETE", `/api/me/assistants/connections/${own.connectionId}`, undefined],
      ["GET", "/api/assistants/settings", undefined],
      ["PUT", "/api/assistants/settings", OFF],
      ["GET", "/api/assistants/connections", undefined],
      ["DELETE", `/api/assistants/connections/${own.connectionId}`, undefined],
      ["GET", "/api/admin/assistants", undefined],
      ["DELETE", `/api/admin/assistants/connections/${own.connectionId}`, undefined],
    ] as const) {
      const response = await asAssistant(world, method, path, body);
      expect(await codeOf(response, 403), `${method} ${path}`).toBe("ASSISTANT_NOT_ALLOWED");
    }
    expect(await statusOf(own.connectionId)).toEqual(["active", null]);
  });
});

describe("organização em somente leitura", () => {
  // Registro do comportamento de hoje: `requireTenant` recusa toda escrita. Abrir uma exceção é
  // decisão do proprietário; a troca de senha e o `revoke` do aplicativo seguem cortando o acesso.
  it("lê as telas, e a escrita é recusada como no resto do app", async () => {
    const world = await assistantWorld(owner);
    const own = await connect(CLAUDE, world.person.cookie, { tenantId: world.tenant.id });
    await setAccessMode(world.tenant.id, "read_only");
    const { cookie } = world.person;

    expect((await mine(cookie)).items).toHaveLength(1);
    for (const response of [
      await call("DELETE", `/api/me/assistants/connections/${own.connectionId}`, { cookie }),
      await put(cookie, OFF),
    ]) {
      expect(await codeOf(response, 403)).toBe("TENANT_READ_ONLY");
    }
  });
});
