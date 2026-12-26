import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { api } from "@/api/app";
import { getDb } from "@/db";
import { withPlatformScope } from "@/db/rls";
import { runAs, type ToolPrincipal } from "@/lib/auth/principal";
import { createMemoryProvider } from "@/lib/email/providers/memory";
import { setEmailProviderForTests } from "@/lib/email/send";
import { eraseUserConnections } from "@/lib/lgpd/mcp-data";
import { availableSets } from "@/lib/mcp/sets";
import { MCP_PLATFORM_TERMS_VERSION } from "@/lib/mcp/terms";
import { phoneValues } from "@/lib/phone/columns";
import { TOOLS } from "@/lib/tools/catalog";
import { isPlatformRead, PLATFORM_READABLE } from "@/lib/tools/routes";
import { makePlatformUser, restoreSettings, type SavedSettings, saveSettings } from "./billing-helpers";
import {
  answer,
  approve,
  asOwner,
  assistantWorld,
  authorizeRequest,
  CHATGPT,
  CLAUDE,
  claimsOf,
  connect,
  connectionById,
  connectionsOf,
  dropPlans,
  enableAssistants,
  exchange,
  fakeTransport,
  grantsOf,
  listTools,
  mcp,
  renew,
  rpc,
  signedRequest,
  type World,
} from "./mcp-helpers";
import { uniquePhone } from "./phone-helpers";
import { call, cleanUp, connectOwner, createTenant, type TestUser } from "./tenant-helpers";

/**
 * A conexão da plataforma (fase M7), e o assistente do `/admin` (AC6) nas mesmas travas de rota: só o proprietário, com 2FA e o interruptor ligado, só consulta, só
 * as rotas nominais, e nunca os clientes das organizações.
 */

/** Todo SQL que a aplicação manda ao banco, lido no driver: é o que prova o que uma rota **não** lê. */
async function sqlOf<T>(run: () => T | Promise<T>) {
  const { options } = (getDb() as unknown as { $client: postgres.Sql }).$client;
  const before = options.debug;
  const sql: string[] = [];
  options.debug = (_connection, query) => void sql.push(query);
  try {
    return { result: await run(), sql };
  } finally {
    options.debug = before;
  }
}

const PASSWORD = "Senha-forte-123";
const PLATFORM = "/api/admin/assistants/platform";
const SETTINGS_KEY = "mcp_platform_enabled";

let owner: postgres.Sql;
let saved: SavedSettings;
/** O proprietário da plataforma, com 2FA, que também é owner de uma organização. */
let boss: TestUser;
let world: World;
/** Uma organização de outra pessoa, com um cliente. */
let client: World;

const setPerson = (id: string, { role = "platform_owner", twoFactor = true } = {}) =>
  owner`update "user" set role = ${role}, two_factor_enabled = ${twoFactor} where id = ${id}`;

const setSwitch = (value: unknown) =>
  owner`
    insert into platform_setting (key, value) values (${SETTINGS_KEY}, ${owner.json(value as never)})
    on conflict (key) do update set value = excluded.value
  `;
const clearSwitch = () => owner`delete from platform_setting where key like 'mcp_platform_%'`;

async function newBoss() {
  const person = await makePlatformUser(owner, "platform_owner");
  await setPerson(person.id);
  return person;
}

const connectPlatform = (person: TestUser, clientId = CLAUDE) =>
  connect(clientId, person.cookie, { scope: "platform" });

const codeOf = async (response: Response) =>
  ((await response.json().catch(() => ({}))) as { code?: string }).code;

beforeAll(async () => {
  owner = connectOwner();
  saved = await saveSettings(owner);
  await fakeTransport();
  boss = await newBoss();
  world = { person: boss, tenant: await createTenant(boss, "Organização do Proprietário") };
  await enableAssistants(owner, world.tenant.id);
  client = await assistantWorld(owner, "Clínica do Cliente");
  const { phone, phoneNormalized, phoneKey } = phoneValues(uniquePhone());
  await asOwner(
    owner,
    (tx) => tx`
      insert into customer (tenant_id, name, email, phone, phone_normalized, phone_key)
      values (${client.tenant.id}, 'Cliente Sigiloso', 'sigiloso@cliente.test',
        ${phone}, ${phoneNormalized}, ${phoneKey})
    `,
  );
}, 60_000);

beforeEach(async () => {
  await setPerson(boss.id);
  await setSwitch(true);
});

afterAll(async () => {
  await restoreSettings(owner, saved);
  await cleanUp(owner);
  await dropPlans(owner);
  await owner.end();
});

const principal = (changes: Partial<ToolPrincipal> = {}): ToolPrincipal => ({
  via: "mcp",
  viaId: "conexao-de-teste",
  // O limite de pedidos é por conexão: uma chave por chamada, para o teste não o esgotar.
  budgetKey: randomUUID(),
  userId: boss.id,
  scope: "platform",
  tenantId: null,
  ...changes,
});

/** Como o despachante chama: em processo, sem cookie. */
const as = (who: ToolPrincipal, method: string, path: string) =>
  runAs(who, () =>
    api.request(path, {
      method,
      headers: method === "GET" ? {} : { "Content-Type": "application/json" },
      body: ["GET", "HEAD", "OPTIONS"].includes(method) ? undefined : "{}",
    }),
  );

const callRequest = (name: string, args: Record<string, unknown> = {}) => ({
  jsonrpc: "2.0",
  id: 7,
  method: "tools/call",
  params: { name, arguments: args },
});

const callTool = async (token: string, name: string, args?: Record<string, unknown>) => {
  const response = await mcp(token, callRequest(name, args));
  expect(response.status, await response.clone().text()).toBe(200);
  const result = await rpc<{ isError?: boolean; content: { text: string }[] }>(response);
  const text = result.content[0]?.text ?? "null";
  return {
    isError: result.isError ?? false,
    text,
    data: JSON.parse(text) as Record<string, unknown>,
  };
};

const toolNames = async (token: string) => {
  const { tools } = await rpc<{ tools: { name: string }[] }>(await mcp(token, listTools));
  return tools.map(({ name }) => name);
};

const PLATFORM_TOOLS = TOOLS.filter(({ set }) => set === "plataforma").map(({ name }) => name);

describe("conectar", () => {
  it("nasce só de consulta, sem organização, com o token estreitado", async () => {
    const { tokens, connectionId } = await connectPlatform(boss);

    expect(await connectionById(owner, connectionId)).toMatchObject({
      scope: "platform",
      status: "active",
      tenant_id: null,
      user_id: boss.id,
      write_enabled: false,
      delete_enabled: false,
      sets: ["plataforma"],
      terms_version: MCP_PLATFORM_TERMS_VERSION,
    });
    const claims = claimsOf(tokens.access_token);
    expect(claims).toMatchObject({ scope_kind: "platform", conn: connectionId });
    expect(claims).not.toHaveProperty("tenant");
    // O aplicativo pediu escrita e exclusão: a plataforma não as concede.
    expect(String(claims.scope).split(" ").sort()).toEqual(["mcp:read", "offline_access"]);
    expect(tokens.scope.split(" ").sort()).toEqual(["mcp:read", "offline_access"]);

    const [audited] = await asOwner(owner, async (tx) => [
      ...(await tx`
        select actor_type, tenant_id from audit_log
        where action = 'mcp.connection_authorized' and target_id = ${connectionId}
      `),
    ]);
    expect(audited).toMatchObject({ actor_type: "platform", tenant_id: null });
  });

  it("renovar não alarga o escopo nem muda o alvo", async () => {
    const { tokens } = await connectPlatform(boss);
    const wider = await renew(CLAUDE, tokens.refresh_token, { scope: "mcp:read mcp:write" });
    expect(wider.status).toBe(400);

    const again = await connectPlatform(boss);
    const renewed = (await (await renew(CLAUDE, again.tokens.refresh_token)).json()) as {
      access_token: string;
    };
    const claims = claimsOf(renewed.access_token);
    expect(claims.scope_kind).toBe("platform");
    expect(claims).not.toHaveProperty("tenant");
    expect(String(claims.scope)).not.toContain("mcp:write");
    expect(await toolNames(renewed.access_token)).toEqual(PLATFORM_TOOLS);
  });

  it("a segunda autorização da pessoa no mesmo aplicativo substitui a primeira, e só ela", async () => {
    const tenant = await connect(CLAUDE, boss.cookie, { tenantId: world.tenant.id });
    const first = await connectPlatform(boss);
    const other = await connectPlatform(boss, CHATGPT);
    const second = await connectPlatform(boss);

    expect(await connectionById(owner, first.connectionId)).toMatchObject({
      status: "revoked",
      revoked_reason: "replaced",
    });
    for (const { connectionId } of [tenant, other, second]) {
      expect((await connectionById(owner, connectionId)).status).toBe("active");
    }
  });

  it("a tela só oferece a plataforma a quem cumpre as travas", async () => {
    const offered = async (person: TestUser) => {
      const signed = await signedRequest(authorizeRequest(CLAUDE), person.cookie);
      const response = await call(
        "GET",
        `/api/me/assistants/authorization?request=${encodeURIComponent(signed)}`,
        { cookie: person.cookie },
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { platform: unknown }).platform;
    };

    expect(await offered(boss)).toMatchObject({ terms: { version: MCP_PLATFORM_TERMS_VERSION } });
    expect(await offered(client.person)).toBeNull();
    await setPerson(boss.id, { twoFactor: false });
    expect(await offered(boss)).toBeNull();
    await setPerson(boss.id, { role: "platform_support" });
    expect(await offered(boss)).toBeNull();
    await setPerson(boss.id);
    await setSwitch(false);
    expect(await offered(boss)).toBeNull();
  });

  it.each<[string, () => Promise<unknown>]>([
    ["sem 2FA", () => setPerson(boss.id, { twoFactor: false })],
    ["sem o papel", () => setPerson(boss.id, { role: "user" })],
    ["só suporte", () => setPerson(boss.id, { role: "platform_support" })],
    ["interruptor desligado", () => setSwitch(false)],
    ["interruptor ausente", () => clearSwitch()],
    ["interruptor com outro valor", () => setSwitch("true")],
  ])("%s: não conecta, sem dizer qual trava, e nada fica gravado", async (_name, lock) => {
    const signed = await signedRequest(authorizeRequest(CLAUDE), boss.cookie);
    await lock();
    const before = (await connectionsOf(owner, boss.id)).length;
    const response = await answer(signed, boss.cookie, { scope: "platform" });

    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("ASSISTANT_FORBIDDEN");
    expect(await connectionsOf(owner, boss.id)).toHaveLength(before);
  });

  it.each<[string, Record<string, unknown>]>([
    ["escrita", { writeEnabled: true }],
    ["exclusão", { deleteEnabled: true }],
    ["organização", { tenantId: "11111111-1111-4111-8111-111111111111" }],
    ["áreas", { sets: ["clientes"] }],
  ])("pedir %s junto: 400", async (_name, extra) => {
    const signed = await signedRequest(authorizeRequest(CLAUDE), boss.cookie);
    const response = await answer(signed, boss.cookie, { scope: "platform", ...extra });
    expect(response.status).toBe(400);
  });

  it("termo de outra versão: 409; pedido sem `mcp:read`: 400", async () => {
    const signed = await signedRequest(authorizeRequest(CLAUDE), boss.cookie);
    const old = await answer(signed, boss.cookie, { scope: "platform", termsVersion: "antigo" });
    expect(old.status).toBe(409);

    const writeOnly = await signedRequest(
      authorizeRequest(CLAUDE, { scope: "mcp:write offline_access" }),
      boss.cookie,
    );
    expect((await answer(writeOnly, boss.cookie, { scope: "platform" })).status).toBe(400);
  });

  it("personificação não autoriza", async () => {
    const person = await newBoss();
    const signed = await signedRequest(authorizeRequest(CLAUDE), person.cookie);
    await owner`
      update session set impersonated_by = ${boss.id},
        impersonation_expires_at = now() + interval '1 hour'
      where user_id = ${person.id}
    `;
    expect((await answer(signed, person.cookie, { scope: "platform" })).status).toBe(403);
  });

  it("desligar entre o aceite e a troca do código: o código não vale", async () => {
    const person = await newBoss();
    const request = authorizeRequest(CLAUDE);
    const { code } = await approve(request, person.cookie, { scope: "platform" });
    const off = await call("PUT", PLATFORM, { cookie: person.cookie, body: { enabled: false } });
    expect(off.status).toBe(200);

    expect((await exchange(request, code)).status).toBe(400);
    const [row] = await connectionsOf(owner, person.id);
    expect(row).toMatchObject({ status: "revoked", revoked_reason: "platform" });
    expect(await grantsOf(owner, row.id)).toEqual({ refresh: 0, consent: 0 });
  });

  it("o aviso por e-mail fala da plataforma, não de uma organização", async () => {
    const mail = createMemoryProvider();
    const person = await newBoss();
    setEmailProviderForTests(mail);
    try {
      await connectPlatform(person);
      const sent = mail.sent.filter(({ tags }) => tags?.template === "assistant-connected");
      expect(sent).toHaveLength(1);
      expect(sent[0].to).toBe(person.email);
      expect(sent[0].text).toContain("administração da plataforma");
      expect(sent[0].text).toContain("/admin/assistentes");
      expect(sent[0].text).not.toContain("null");
    } finally {
      setEmailProviderForTests(undefined);
    }
  });
});

describe("cada chamada relê as travas", () => {
  let token: string;
  let refresh: string;
  beforeAll(async () => {
    await setPerson(boss.id);
    await setSwitch(true);
    ({ access_token: token, refresh_token: refresh } = (await connectPlatform(boss)).tokens);
  });

  it.each<[string, () => Promise<unknown>]>([
    ["2FA desligado", () => setPerson(boss.id, { twoFactor: false })],
    ["papel perdido", () => setPerson(boss.id, { role: "user" })],
    ["rebaixado a suporte", () => setPerson(boss.id, { role: "platform_support" })],
    ["interruptor desligado", () => setSwitch(false)],
    ["interruptor ausente", () => clearSwitch()],
    ["interruptor com outro valor", () => setSwitch(1)],
    ["conta banida", () => owner`update "user" set banned = true where id = ${boss.id}`],
    [
      "e-mail não verificado",
      () => owner`update "user" set email_verified = false where id = ${boss.id}`,
    ],
  ])("%s: 401 já na chamada seguinte", async (_name, lock) => {
    expect((await mcp(token)).status).toBe(200);
    await lock();
    try {
      expect((await mcp(token)).status).toBe(401);
    } finally {
      await owner`update "user" set banned = false, email_verified = true where id = ${boss.id}`;
    }
  });

  it("renovar com a trava fechada não dá um token que chame", async () => {
    await setPerson(boss.id, { twoFactor: false });
    const response = await renew(CLAUDE, refresh);
    const { access_token: renewed } = (await response.json()) as { access_token?: string };
    if (renewed) expect((await mcp(renewed)).status).toBe(401);
    else expect(response.status).toBe(400);
  });

  it("token de organização não serve a uma linha virada para a plataforma", async () => {
    const { connectionId, tokens } = await connect(CHATGPT, boss.cookie, {
      tenantId: world.tenant.id,
    });
    // O CHECK impede escopo e organização divergentes: a troca precisa ser completa.
    await expect(
      asOwner(
        owner,
        (tx) => tx`update mcp_connection set scope = 'platform' where id = ${connectionId}`,
      ),
    ).rejects.toThrow();
    await asOwner(owner, async (tx) => {
      await tx`delete from mcp_connection where scope = 'platform' and client_id = ${CHATGPT} and user_id = ${boss.id}`;
      await tx`
        update mcp_connection set scope = 'platform', tenant_id = null, sets = '{plataforma}'
        where id = ${connectionId}
      `;
    });
    expect((await mcp(tokens.access_token)).status).toBe(401);
  });
});

describe("o que cada conexão enxerga", () => {
  it("a da plataforma vê só o conjunto dela; a de organização nunca o vê", async () => {
    const platform = (await connectPlatform(boss)).tokens.access_token;
    const tenant = (await connect(CLAUDE, boss.cookie, { tenantId: world.tenant.id })).tokens
      .access_token;

    expect(PLATFORM_TOOLS).toHaveLength(6);
    expect(await toolNames(platform)).toEqual(PLATFORM_TOOLS);
    const listed = await toolNames(tenant);
    expect(listed).toContain("contexto_da_conexao");
    expect(listed.filter((name) => PLATFORM_TOOLS.includes(name))).toEqual([]);

    // Chamar pelo nome não contorna a lista.
    for (const [token, name] of [
      [tenant, "ler_resumo_da_plataforma"],
      [platform, "contexto_da_conexao"],
      [platform, "listar_equipe"],
    ]) {
      const body = await (await mcp(token, callRequest(name))).text();
      expect(body, name).toMatch(/"error"|"isError":true/);
      expect(body).not.toContain("por_situacao");
    }
  });

  it("com todas as áreas ligadas, nenhuma ferramenta passa de uma conexão para a outra", async () => {
    // Sem o módulo da base de conhecimento, a área dela não é oferecida: o teste vale do mesmo jeito.
    const sets = availableSets();
    await enableAssistants(owner, client.tenant.id, { sets, personalData: true, write: true });
    // Outro proprietário: autorizar é limitado a 30 por minuto por pessoa, e o arquivo já gasta quase tudo.
    const platform = (await connectPlatform(await newBoss())).tokens.access_token;
    const { access_token: tenant } = (
      await connect(CLAUDE, client.person.cookie, {
        tenantId: client.tenant.id,
        sets,
        writeEnabled: true,
      })
    ).tokens;

    // Quem conectou é o dono da organização: vê todas as dela, e só elas.
    const offered: readonly string[] = ["basico", ...sets];
    // Os pedidos de exclusão ficam de fora: a trava deles está fechada (`approval.test.ts`).
    const ofTenant = TOOLS.filter(({ set, category }) => offered.includes(set) && category !== "delete").map(({ name }) => name);
    expect(ofTenant).toEqual(expect.arrayContaining(["ler_cliente", "ler_organizacao"]));
    expect(await toolNames(tenant)).toEqual(ofTenant);
    expect(await toolNames(platform)).toEqual(PLATFORM_TOOLS);

    // O nome da outra é desconhecido do protocolo: erro sem `result`, com o id certo ou sem ele.
    for (const [token, names] of [
      [platform, ofTenant],
      [tenant, PLATFORM_TOOLS],
    ] as const) {
      for (const name of names) {
        for (const args of [{}, { id: client.tenant.id }]) {
          const body = await (await mcp(token, callRequest(name, args))).text();
          expect(body, name).toContain('"error"');
          expect(body, name).not.toContain('"result"');
        }
      }
    }
    await enableAssistants(owner, client.tenant.id);
  }, 60_000);
});

describe("as seis ferramentas", () => {
  let token: string;
  beforeAll(async () => {
    await setPerson(boss.id);
    await setSwitch(true);
    token = (await connectPlatform(boss)).tokens.access_token;
    await owner`
      update "user" set phone = '+55 11 98888-7777', ban_reason = 'motivo-secreto-do-banimento'
      where id = ${client.person.id}
    `;
  });

  it("respondem, e nada do que é proibido sai", async () => {
    const texts: string[] = [];
    const run = async (name: string, args?: Record<string, unknown>) => {
      const result = await callTool(token, name, args);
      expect(result.isError, result.text).toBe(false);
      texts.push(result.text);
      return result.data;
    };

    const overview = await run("ler_resumo_da_plataforma");
    expect(overview.organizacoes).toMatchObject({ total: expect.any(Number) });
    expect(overview).not.toHaveProperty("clientes");

    const organizations = await run("listar_organizacoes", { busca: "Clínica do Cliente" });
    expect(organizations).toMatchObject({ pagina: 1, aviso: expect.stringContaining("dado") });
    expect(organizations.itens).toContainEqual(
      expect.objectContaining({
        id: client.tenant.id,
        third_party_content: { nome: "Clínica do Cliente" },
      }),
    );

    const organization = await run("ler_organizacao_da_plataforma", { id: client.tenant.id });
    expect(organization).toMatchObject({ id: client.tenant.id, pessoas_na_equipe: 1 });
    const limits = organization.limites as { recurso: string; uso?: number }[];
    expect(limits).toContainEqual(expect.objectContaining({ recurso: "membros", uso: 1 }));
    expect(limits.find(({ recurso }) => recurso === "clientes") ?? {}).not.toHaveProperty("uso");

    const { planos } = await run("listar_planos");
    expect((planos as unknown[]).length).toBeGreaterThan(0);

    const people = await run("listar_usuarios_da_plataforma", { busca: client.person.email });
    expect(people).toMatchObject({ total: 1, tem_mais: false });
    expect(people.itens).toEqual([
      expect.objectContaining({
        id: client.person.id,
        third_party_content: expect.objectContaining({ email: client.person.email }),
      }),
    ]);

    await owner`update "user" set email_verified = false where id = ${client.person.id}`;
    const person = await run("ler_usuario_da_plataforma", { id: client.person.id });
    expect(person).toMatchObject({ situacao: "ativa", email_confirmado: false });
    expect(person.organizacoes).toEqual([
      expect.objectContaining({ id: client.tenant.id, papel: expect.any(String) }),
    ]);

    const all = texts.join("\n");
    for (const forbidden of [
      "98888",
      "motivo-secreto",
      "Cliente Sigiloso",
      "sigiloso@cliente.test",
      "twoFactor",
      "sessions",
      "phone",
      "price_",
    ]) {
      expect(all, forbidden).not.toContain(forbidden);
    }
  });

  it("toda ferramenta com id: o de outra coisa não é achado, nem o de um cliente", async () => {
    const [customer] = await asOwner(
      owner,
      (tx) => tx<{ id: string }[]>`select id from customer where tenant_id = ${client.tenant.id}`,
    );
    const wrong: Record<string, string[]> = {
      ler_organizacao_da_plataforma: [client.person.id, customer?.id as string],
      ler_usuario_da_plataforma: [client.tenant.id, customer?.id as string],
    };
    // O par de `CROSSED`, em `mcp-isolation.test.ts`: ferramenta nova com id entra aqui.
    const takesId = TOOLS.filter(
      ({ scope, jsonSchema }) =>
        scope === "platform" && JSON.stringify(jsonSchema).includes('"minLength":36'),
    );
    expect(takesId.map(({ name }) => name).sort()).toEqual(Object.keys(wrong).sort());
    for (const [name, ids] of Object.entries(wrong)) {
      for (const id of ids) {
        const result = await callTool(token, name, { id });
        expect(result, name).toMatchObject({ isError: true, data: { codigo: "nao_encontrado" } });
        expect(result.text).not.toContain("Sigiloso");
      }
    }
  });

  it("id que não existe e argumento a mais viram recusa legível", async () => {
    const missing = await callTool(token, "ler_organizacao_da_plataforma", {
      id: "00000000-0000-4000-8000-000000000000",
    });
    expect(missing).toMatchObject({ isError: true, data: { codigo: "nao_encontrado" } });
    const extra = await callTool(token, "listar_usuarios_da_plataforma", { scope: "portal" });
    expect(extra).toMatchObject({ isError: true, data: { codigo: "entrada_invalida" } });
  });

  it("cada resposta tem só as chaves previstas", async () => {
    const id = client.person.id;
    const calls: [string, Record<string, unknown> | undefined, string[]][] = [
      [
        "ler_resumo_da_plataforma",
        undefined,
        ["organizacoes", "contas", "testes_que_vencem_em_7_dias", "planos_ativos", "avisos_de_pagamento_com_falha", "tarefas_com_falha"],
      ],
      [
        "listar_organizacoes",
        { busca: "Clínica do Cliente" },
        ["id", "third_party_content", "situacao", "plano", "teste_ate", "pessoas_na_equipe", "criada_em"],
      ],
      [
        "ler_organizacao_da_plataforma",
        { id: client.tenant.id },
        ["id", "third_party_content", "aviso", "situacao", "criada_em", "pessoas_na_equipe", "plano", "assinatura", "limites"],
      ],
      [
        "listar_planos",
        undefined,
        ["id", "nome", "gratuito", "ativo", "organizacoes", "recursos", "limites", "precos"],
      ],
      [
        "listar_usuarios_da_plataforma",
        { busca: client.person.email },
        ["id", "third_party_content", "papel_na_plataforma", "situacao", "email_confirmado", "outras_organizacoes", "criada_em"],
      ],
      [
        "ler_usuario_da_plataforma",
        { id },
        ["id", "third_party_content", "aviso", "papel_na_plataforma", "situacao", "email_confirmado", "criada_em", "organizacoes"],
      ],
    ];
    for (const [name, args, allowed] of calls) {
      const { data } = await callTool(token, name, args);
      const list = (data.itens ?? data.planos) as Record<string, unknown>[] | undefined;
      for (const row of list ?? [data]) {
        expect(Object.keys(row).filter((key) => !allowed.includes(key)), name).toEqual([]);
        expect(Object.keys((row.third_party_content ?? {}) as object).join(), name).toMatch(
          /^(|nome|nome,email|nome,email,organizacoes)$/,
        );
      }
      if (list) expect(list.length, name).toBeGreaterThan(0);
    }
  });

  it("a chamada fica em `tool_call` sem organização, e a organização não a vê", async () => {
    const rows = await asOwner(owner, async (tx) => [
      ...(await tx`
        select tenant_id, outcome from tool_call
        where user_id = ${boss.id} and tool = 'ler_resumo_da_plataforma'
      `),
    ]);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((row) => row.tenant_id === null)).toBe(true);
    const activity = await call("GET", "/api/assistants/activity", { cookie: boss.cookie });
    expect(activity.status).toBe(200);
    expect(await activity.text()).not.toContain("ler_resumo_da_plataforma");
  });
});

const ID = "00000000-0000-4000-8000-000000000000";
const concrete = (path: string) => path.replace(/:[A-Za-z0-9]+(\{[^}]*\})?/g, ID);

const routes = [
  ...new Map(
    api.routes
      .filter(({ method, path }) => method !== "ALL" && path.startsWith("/api/") && !path.includes("*"))
      .map(({ method, path }) => [`${method} ${path}`, { method, path }]),
  ).values(),
];

/** As duas origens que agem pela plataforma: uma conexão MCP e o assistente do `/admin`. */
const VIAS = ["mcp", "assistant"] as const;

describe.each(VIAS)("o principal da plataforma nas rotas da API, por %s", (via) => {
  const acting = (changes: Partial<ToolPrincipal> = {}) => principal({ via, ...changes });

  it("toda rota com sessão recusa, fora os GET da lista", async () => {
    expect(routes.length).toBeGreaterThan(100);
    const open: string[] = [];
    const passed: string[] = [];
    for (const { method, path } of routes) {
      const target = concrete(path);
      const response = await as(acting(), method, target);
      if (isPlatformRead(method, target)) {
        passed.push(`${method} ${path}`);
        expect([200, 404], path).toContain(response.status);
        continue;
      }
      if (response.status === 403 && (await codeOf(response.clone())) === "ASSISTANT_NOT_ALLOWED") {
        continue;
      }
      // Não passou pela guarda da equipe: então é pública ou do portal, e responde igual sem principal.
      const ip = `10.99.${open.length >> 8}.${open.length & 255}`;
      const anonymous = await api.request(target, {
        method,
        headers: {
          "X-Forwarded-For": ip,
          ...(method === "GET" ? {} : { "Content-Type": "application/json" }),
        },
        body: method === "GET" ? undefined : "{}",
      });
      expect(response.status, `${method} ${path}`).toBe(anonymous.status);
      open.push(`${method} ${path}`);
    }
    expect(passed.sort()).toEqual(PLATFORM_READABLE.map((path) => `GET ${path}`).sort());
    // Públicas de propósito: domínios sem a sessão da equipe e, uma a uma, as demais.
    const publicRoutes = [
      "GET /api/health",
      "GET /api/ready",
      "GET /api/inbox/media-out/:token",
      "GET /api/invitations/:id",
      "POST /api/contact",
      "POST /api/csp-report",
    ];
    expect(
      open.filter(
        (key) =>
          !/^\w+ \/api\/(auth|auth-ext|portal|webhooks)\//.test(key) && !publicRoutes.includes(key),
      ),
    ).toEqual([]);
  }, 120_000);

  it.each(["POST", "PUT", "PATCH", "DELETE", "HEAD"])(
    "%s nas rotas da lista: nada abre",
    async (method) => {
      for (const path of PLATFORM_READABLE) {
        const target = path.replace(":id", client.tenant.id);
        expect(isPlatformRead(method, target)).toBe(false);
        const response = await as(acting(), method, target);
        expect(response.status, `${method} ${path}`).toBe(403);
      }
    },
  );

  it("nenhuma rota de organização, mesmo de quem também é owner de uma", async () => {
    for (const path of [
      "/api/me",
      "/api/tenant",
      "/api/team",
      "/api/customers",
      "/api/tags",
      "/api/audit",
    ]) {
      const response = await as(acting(), "GET", path);
      expect(response.status, path).toBe(403);
      expect(await codeOf(response)).toBe("ASSISTANT_NOT_ALLOWED");
    }
  });

  it("o caminho precisa ser o da lista, inteiro", () => {
    for (const path of [
      "/api/admin/tenants/",
      "/api/admin/tenants/abc",
      `/api/admin/tenants/${ID}/deletion`,
      "/api/admin/portal-users",
      "/api/admin//users",
      "/api/admin/audit",
      "/x/api/admin/users",
    ]) {
      expect(isPlatformRead("GET", path), path).toBe(false);
    }
  });

  it.each<[string, () => Promise<unknown>, Partial<ToolPrincipal>]>([
    ["sem 2FA, também fora de produção", () => setPerson(boss.id, { twoFactor: false }), {}],
    ["sem o papel", () => setPerson(boss.id, { role: "user" }), {}],
    ["suporte", () => setPerson(boss.id, { role: "platform_support" }), {}],
    ["por um agente", async () => {}, { via: "agent" }],
  ])("%s: 403 na própria rota", async (_name, lock, changes) => {
    await lock();
    for (const path of PLATFORM_READABLE) {
      const target = path.replace(":id", client.tenant.id);
      const response = await as(acting(changes), "GET", target);
      expect(response.status, path).toBe(403);
      expect(await codeOf(response)).toBe("ASSISTANT_NOT_ALLOWED");
    }
  });

  it("o de organização não ganha o /admin, nem agindo pelo proprietário com 2FA", async () => {
    for (const path of PLATFORM_READABLE) {
      const response = await as(
        acting({ scope: "tenant", tenantId: world.tenant.id }),
        "GET",
        path.replace(":id", client.tenant.id),
      );
      expect(response.status, path).toBe(403);
    }
  });
});

describe.each(VIAS)("os clientes dos owners, por %s", (via) => {
  const acting = () => principal({ via });
  const CLIENT_TABLES =
    /\b(customers?|customer_\w+|contact\w*|chat_contact\w*|conversation\w*|message|message_\w+|portal_\w+)\b/i;

  it("o detector enxerga: a mesma rota, na tela, lê `customer`", async () => {
    const { result, sql } = await sqlOf(() =>
      call("GET", "/api/admin/overview", { cookie: boss.cookie }),
    );
    expect(result.status).toBe(200);
    expect(await result.json()).toHaveProperty("customers");
    expect(sql.some((query) => CLIENT_TABLES.test(query))).toBe(true);
  });

  it.each([...PLATFORM_READABLE])("GET %s não toca nas tabelas deles", async (path) => {
    const id = path.includes("users") ? client.person.id : client.tenant.id;
    const { result, sql } = await sqlOf(() => as(acting(), "GET", path.replace(":id", id)));

    expect(result.status, await result.clone().text()).toBe(200);
    expect(sql.length).toBeGreaterThan(0);
    expect(sql.filter((query) => CLIENT_TABLES.test(query))).toEqual([]);
    expect(await result.text()).not.toMatch(/sigiloso/i);
  });

  it("a lista de usuários do portal não abre", async () => {
    const { result, sql } = await sqlOf(() =>
      as(acting(), "GET", "/api/admin/users?scope=portal"),
    );
    expect(result.status).toBe(403);
    expect(await codeOf(result)).toBe("ASSISTANT_NOT_ALLOWED");
    expect(sql.filter((query) => CLIENT_TABLES.test(query))).toEqual([]);
  });

  it("nenhuma rota de cliente está na lista", () => {
    expect(PLATFORM_READABLE.filter((path) => /portal|inbox|customer|conversation/.test(path))).toEqual([]);
  });
});

describe("o interruptor", () => {
  const put = (person: TestUser, body: unknown) =>
    call("PUT", PLATFORM, { cookie: person.cookie, body });
  const identity = { password: PASSWORD };
  const view = async (person: TestUser) => {
    const response = await call("GET", "/api/admin/assistants", { cookie: person.cookie });
    expect(response.status).toBe(200);
    return ((await response.json()) as { platform: Record<string, unknown> | null }).platform;
  };
  /** Sem 2FA: com ele, `confirmIdentity` pede também o código do aplicativo autenticador. */
  let plain: TestUser;
  beforeAll(async () => {
    plain = await makePlatformUser(owner, "platform_owner");
  });
  beforeEach(async () => {
    await clearSwitch();
  });

  it("nasce desligado, e só o proprietário o vê e muda", async () => {
    expect(await view(plain)).toMatchObject({ enabled: false, termsVersion: null });
    const support = await makePlatformUser(owner, "platform_support");
    expect(await view(support)).toBeNull();
    for (const person of [support, client.person]) {
      expect((await put(person, { enabled: true, identity })).status).toBe(403);
    }
    expect((await call("PUT", PLATFORM, { body: { enabled: true } })).status).toBe(401);
  });

  it("ligar pede o termo e a senha certa; o aceite e a mudança ficam na auditoria", async () => {
    const termsVersion = MCP_PLATFORM_TERMS_VERSION;
    const wrong = { password: "errada-123456" };
    const refusals: [unknown, number, string][] = [
      [{ enabled: true, identity }, 400, "ASSISTANT_TERMS_REQUIRED"],
      [{ enabled: true, identity, termsVersion: "antigo" }, 409, "TERMS_OUTDATED"],
      [{ enabled: true, termsVersion }, 403, "IDENTITY_REQUIRED"],
      [{ enabled: true, termsVersion, identity: wrong }, 403, "INVALID_CREDENTIALS"],
    ];
    for (const [body, status, code] of refusals) {
      const response = await put(plain, body);
      expect(response.status, code).toBe(status);
      expect(await codeOf(response)).toBe(code);
      expect(await view(plain)).toMatchObject({ enabled: false, termsVersion: null });
    }
    const extra = { enabled: true, termsVersion, identity, writeEnabled: true };
    expect((await put(plain, extra)).status).toBe(400);

    expect((await put(plain, { enabled: true, termsVersion, identity })).status).toBe(200);
    expect(await view(plain)).toMatchObject({ enabled: true, termsVersion });
    const actions = await asOwner(owner, async (tx) => [
      ...(await tx<{ action: string; actor_type: string }[]>`
        select action, actor_type from audit_log
        where actor_id = ${plain.id} and tenant_id is null and action like 'mcp.%'
      `),
    ]);
    expect(actions.map(({ action }) => action).sort()).toEqual([
      "mcp.platform_setting_updated",
      "mcp.terms_accepted",
    ]);
    expect(actions.every((row) => row.actor_type === "platform")).toBe(true);
  });

  it("com 2FA, ligar sem o código é recusado", async () => {
    const response = await put(boss, {
      enabled: true,
      termsVersion: MCP_PLATFORM_TERMS_VERSION,
      identity,
    });
    expect(response.status).toBe(403);
    expect(await codeOf(response)).toBe("INVALID_CREDENTIALS");
  });

  it("a rota geral de configurações não o liga", async () => {
    await call("PATCH", "/api/admin/settings", {
      cookie: plain.cookie,
      body: { trialDays: 14, mcp_platform_enabled: true, mcpPlatformEnabled: true },
    });
    expect(await view(plain)).toMatchObject({ enabled: false });
  });

  it("desligar revoga todas as da plataforma na hora, e só elas", async () => {
    await setSwitch(true);
    const second = await newBoss();
    const tenant = await connect(CLAUDE, boss.cookie, { tenantId: world.tenant.id });
    const mine = await connectPlatform(boss);
    const theirs = await connectPlatform(second);
    // Cada proprietário vê também as dos outros, com o nome da pessoa.
    const listed = (await view(second))?.items as { id: string; personName: string }[];
    expect(listed.map(({ id }) => id)).toEqual(
      expect.arrayContaining([mine.connectionId, theirs.connectionId]),
    );
    expect(listed.every(({ personName }) => personName.length > 0)).toBe(true);

    expect((await put(plain, { enabled: false })).status).toBe(200);
    for (const { tokens, connectionId } of [mine, theirs]) {
      expect(await connectionById(owner, connectionId)).toMatchObject({
        status: "revoked",
        revoked_reason: "platform",
      });
      expect((await mcp(tokens.access_token)).status).toBe(401);
      expect((await renew(CLAUDE, tokens.refresh_token)).status).toBe(400);
    }
    expect((await mcp(tenant.tokens.access_token)).status).toBe(200);

    // Ligar de novo não ressuscita ninguém.
    await setSwitch(true);
    expect((await mcp(mine.tokens.access_token)).status).toBe(401);
  });

  /** Segura a trava da plataforma e enfileira os pedidos, na ordem: o Postgres atende por chegada. */
  async function inOrder(...requests: (() => Response | Promise<Response>)[]) {
    const waiting = async () => {
      const [row] = await owner<{ total: number }[]>`
        select count(*)::int as total from pg_locks l join pg_database d on d.oid = l.database
        where l.locktype = 'advisory' and not l.granted and d.datname = current_database()
      `;
      return row?.total ?? 0;
    };
    let sent: (Response | Promise<Response>)[] = [];
    await owner.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended('mcp.platform', 0))`;
      for (const [index, send] of requests.entries()) {
        sent = [...sent, send()];
        await expect.poll(waiting, { timeout: 10_000 }).toBe(index + 1);
      }
    });
    return Promise.all(sent);
  }

  it.each(["autorizar", "desligar"])("ao mesmo tempo, %s primeiro: nada fica de pé", async (first) => {
    await setSwitch(true);
    const person = await newBoss();
    const signed = await signedRequest(authorizeRequest(CLAUDE), person.cookie);
    const accept = () => answer(signed, person.cookie, { scope: "platform" });
    const off = () => put(plain, { enabled: false });
    const [one, two] = await inOrder(...(first === "autorizar" ? [accept, off] : [off, accept]));
    const [accepted, turnedOff] = first === "autorizar" ? [one, two] : [two, one];
    expect(turnedOff?.status).toBe(200);
    // Depois de desligar, o aceite é recusado. Antes, a revogação alcança a `pending` que ele criou.
    if (first === "desligar") expect(accepted?.status).toBe(403);
    else expect([200, 400]).toContain(accepted?.status);
    const live = (await connectionsOf(owner, person.id)).filter(
      ({ scope, status }) => scope === "platform" && status !== "revoked",
    );
    expect(live).toEqual([]);
  });
});

describe("ao trocar o código", () => {
  it.each<[string, (id: string) => Promise<unknown>]>([
    ["2FA desligado", (id) => setPerson(id, { twoFactor: false })],
    ["papel perdido", (id) => setPerson(id, { role: "user" })],
    ["interruptor desligado direto no banco", () => setSwitch(false)],
  ])("%s depois do aceite: não ativa, não emite e não derruba a anterior", async (_name, lock) => {
    const person = await newBoss();
    const previous = await connectPlatform(person);
    const request = authorizeRequest(CLAUDE);
    const { code } = await approve(request, person.cookie, { scope: "platform" });
    await lock(person.id);

    const response = await exchange(request, code);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: "invalid_grant" });
    const states = (await connectionsOf(owner, person.id)).map(({ id, status }) => [id, status]);
    expect(states).toContainEqual([previous.connectionId, "active"]);
    expect(states.filter(([, status]) => status === "active")).toHaveLength(1);
  });
});

describe("revogação", () => {
  it("trocar a senha derruba a da plataforma", async () => {
    // Sem 2FA no login: só a marca, que `newBoss` grava, é o que a conexão confere.
    const person = await newBoss();
    const { connectionId, tokens } = await connectPlatform(person);
    const response = await call("POST", "/api/auth/change-password", {
      cookie: person.cookie,
      body: { currentPassword: PASSWORD, newPassword: "Outra-senha-456" },
    });
    expect(response.status).toBe(200);
    expect(await connectionById(owner, connectionId)).toMatchObject({
      status: "revoked",
      revoked_reason: "password",
    });
    expect((await mcp(tokens.access_token)).status).toBe(401);
  });

  it("o proprietário revoga pela tela; o suporte não", async () => {
    // Outra pessoa: `authorize` aceita 30 por minuto de cada uma, e `boss` já gastou as dela.
    const person = await newBoss();
    const { connectionId, tokens } = await connectPlatform(person);
    const path = `/api/admin/assistants/connections/${connectionId}`;
    const support = await makePlatformUser(owner, "platform_support");
    expect((await call("DELETE", path, { cookie: support.cookie })).status).toBe(403);
    expect((await call("DELETE", path, { cookie: boss.cookie })).status).toBe(204);
    expect((await mcp(tokens.access_token)).status).toBe(401);
  });

  it("banir a pessoa revoga a conexão da plataforma", async () => {
    const person = await newBoss();
    const { connectionId, tokens } = await connectPlatform(person);
    // Um proprietário não é banido por outro: antes ele perde o papel.
    await setPerson(person.id, { role: "user" });
    const response = await call("POST", `/api/admin/users/${person.id}/ban`, {
      cookie: boss.cookie,
      body: { reason: "teste" },
    });
    expect(response.status, await response.clone().text()).toBe(200);
    expect((await connectionById(owner, connectionId)).status).toBe("revoked");
    expect((await mcp(tokens.access_token)).status).toBe(401);
  });

  it("conta anonimizada: a conexão cai e a autoria sai do interruptor", async () => {
    const person = await newBoss();
    const { connectionId } = await connectPlatform(person);
    await owner`update platform_setting set updated_by = ${person.id} where key = ${SETTINGS_KEY}`;
    await withPlatformScope("teste", (tx) => eraseUserConnections(tx, person.id));
    expect((await connectionById(owner, connectionId)).status).toBe("revoked");
    const [row] = await owner`
      select value, updated_by from platform_setting where key = ${SETTINGS_KEY}
    `;
    expect(row).toMatchObject({ value: true, updated_by: null });
  });
});
