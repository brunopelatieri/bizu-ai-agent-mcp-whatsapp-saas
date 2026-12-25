import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withPlatformScope } from "@/db/rls";
import { pruneOldData } from "@/jobs/maintenance";
import { revokeConnections } from "@/lib/auth/mcp-connections";
import { resetEnvForTests } from "@/lib/env";
import { buildExportFiles } from "@/lib/lgpd/export";
import { eraseUserConnections, purgeTenantConnections } from "@/lib/lgpd/mcp-data";
import { addMember, call, cleanUp, connectOwner } from "./tenant-helpers";
import {
  approve,
  asOwner,
  assistantWorld,
  authorizeRequest,
  CLAUDE,
  CLAUDE_CODE,
  claimsOf,
  connect,
  connectionById,
  connectionsOf,
  contextOf,
  dropClients,
  enableAssistants,
  exchange,
  grantsOf,
  listTools,
  mcp,
  memberOf,
  RESOURCE,
  APP_BASE,
  raw,
  renew,
  revoke,
  rpc,
  type Tokens,
  fakeTransport,
  vouchPhone,
} from "./mcp-helpers";

/** A conexão relida a cada pedido, a renovação com rotação e tudo o que a derruba. */

let owner: postgres.Sql;

beforeAll(async () => {
  owner = connectOwner();
  await fakeTransport();
});

afterAll(async () => {
  await cleanUp(owner);
  await owner.end();
});

async function connected(clientId = CLAUDE) {
  const world = await assistantWorld(owner);
  const connection = await connect(clientId, world.person.cookie, { tenantId: world.tenant.id });
  return { ...world, ...connection };
}

const accessTokenOf = async (response: Response) => ((await response.json()) as Tokens);

/** Passa da tolerância de 30 s sem esperar: envelhece a rotação no banco. */
const ageRotation = (connectionId: string) =>
  owner`
    update oauth_refresh_token
    set rotation_replay_expires_at = now() - interval '1 minute',
        rotated_at = now() - interval '2 minutes', revoked = now() - interval '2 minutes'
    where reference_id = ${connectionId} and rotated_at is not null
  `;

describe("/api/mcp", () => {
  it("lista as ferramentas do básico e chama contexto_da_conexao", async () => {
    const { tokens, tenant, connectionId } = await connected();
    const response = await mcp(tokens.access_token);
    expect(response.status, await response.clone().text()).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    const result = await rpc<{ tools: { name: string; annotations: Record<string, unknown> }[] }>(
      response,
    );
    // Quem as define é o núcleo (`src/lib/tools/registry.test.ts`); aqui, que o owner vê todas.
    expect(result.tools.map(({ name }) => name)).toEqual([
      "contexto_da_conexao",
      "ler_plano_e_uso",
      "listar_equipe",
      "listar_etiquetas",
      "listar_campos_adicionais",
      "listar_numeros_de_whatsapp",
    ]);
    expect(result.tools[0]?.annotations).toMatchObject({
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    });

    const context = await contextOf(tokens.access_token);
    expect(context).toMatchObject({
      organizacao: "Clínica Teste",
      papel: "Proprietário",
      aplicativo: "Claude",
      areas: ["basico"],
    });
    const text = JSON.stringify(context);
    for (const secret of [tokens.access_token, tenant.id, connectionId]) {
      expect(text).not.toContain(secret);
    }
    expect((await connectionById(owner, connectionId))?.last_used_at).not.toBeNull();
  });

  it("o contexto é a interseção da conexão com o teto de agora", async () => {
    const { person, tenant } = await assistantWorld(owner);
    const full = { write: true, delete: true, sets: ["clientes"], personalData: true };
    await enableAssistants(owner, tenant.id, full);
    const { tokens } = await connect(CLAUDE, person.cookie, {
      tenantId: tenant.id,
      writeEnabled: true,
      deleteEnabled: true,
      sets: ["clientes"],
    });
    expect(await contextOf(tokens.access_token)).toMatchObject({
      pode: { consultar: true, editar: true, pedir_exclusao: true },
      areas: ["basico", "clientes"],
    });

    await enableAssistants(owner, tenant.id, { sets: ["clientes"] });
    expect(await contextOf(tokens.access_token)).toMatchObject({
      pode: { consultar: true, editar: false, pedir_exclusao: false },
      areas: ["basico"],
    });
  });

  it("sem token, malformado, adulterado ou de outra chave: o mesmo 401", async () => {
    const { tokens } = await connected();
    const [head, body, signature] = tokens.access_token.split(".");
    const other = Buffer.from(
      JSON.stringify({ ...claimsOf(tokens.access_token), tenant: randomUUID() }),
    ).toString("base64url");
    const none = `${Buffer.from('{"alg":"none"}').toString("base64url")}.${body}.`;

    for (const token of [null, "x", `${head}.${other}.${signature}`, none, tokens.refresh_token]) {
      const response = await mcp(token);
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toBe(
        `Bearer resource_metadata="${APP_BASE}/.well-known/oauth-protected-resource/api/mcp", scope="mcp:read"`,
      );
    }
  });

  it("token vencido: 401", async () => {
    const { tokens } = await connected();
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61 * 60_000 });
    try {
      expect((await mcp(tokens.access_token)).status).toBe(401);
    } finally {
      vi.useRealTimers();
    }
  });

  it("cookie de sessão não abre", async () => {
    const { person } = await connected();
    expect((await mcp(null, listTools, { Cookie: person.cookie })).status).toBe(401);
  });

  it("GET, DELETE e PUT: 405; Origin de outro site: 403", async () => {
    const { tokens } = await connected();
    for (const method of ["GET", "DELETE", "PUT"]) {
      const response = await raw(method, "/api/mcp", {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      });
      expect(response.status).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }
    const origin = (value: string) => mcp(tokens.access_token, listTools, { Origin: value });
    expect((await origin("https://malicioso.example")).status).toBe(403);
    expect((await origin("null")).status).toBe(403);
    expect((await origin("https://claude.ai")).status).toBe(200);
  });

  describe("cada pedido relê tudo", () => {
    it.each<[string, (ids: { tenant: string; person: string; conn: string }) => Promise<unknown>]>([
      ["conexão revogada", ({ conn }) => revokeConnections({ id: conn }, { reason: "owner" })],
      [
        "papel sem assistant:connect",
        async ({ tenant, person }) => {
          await owner`
            insert into organization_role (organization_id, role, permission)
            values (${tenant}, 'sem-assistente', '{"customer":["read"]}')
          `;
          await owner`update member set role = 'sem-assistente' where user_id = ${person}`;
        },
      ],
      ["recurso desligado", ({ tenant }) => enableAssistants(owner, tenant, { enabled: false })],
      [
        "organização suspensa",
        ({ tenant }) => owner`update organization set status = 'suspended' where id = ${tenant}`,
      ],
      [
        "organização bloqueada",
        ({ tenant }) => owner`update organization set access_mode = 'locked' where id = ${tenant}`,
      ],
      ["pessoa fora da organização", ({ person }) => owner`delete from member where user_id = ${person}`],
      [
        "e-mail deixou de estar confirmado",
        ({ person }) => owner`update "user" set email_verified = false where id = ${person}`,
      ],
      ["pessoa banida", ({ person }) => owner`update "user" set banned = true where id = ${person}`],
      [
        "2FA passou a ser exigido",
        ({ tenant }) => owner`
          update organization set settings = '{"require_2fa": true}' where id = ${tenant}
        `,
      ],
      [
        "conexão de outra pessoa",
        async ({ conn }) => {
          const { person } = await assistantWorld(owner);
          await asOwner(
            owner,
            (tx) => tx`update mcp_connection set user_id = ${person.id} where id = ${conn}`,
          );
        },
      ],
      [
        "conexão de outra organização",
        async ({ conn }) => {
          const { tenant } = await assistantWorld(owner);
          await asOwner(
            owner,
            (tx) => tx`update mcp_connection set tenant_id = ${tenant.id} where id = ${conn}`,
          );
        },
      ],
    ])("%s: 401 na chamada seguinte", async (_name, change) => {
      const { tokens, tenant, person, connectionId } = await connected();
      expect((await mcp(tokens.access_token)).status).toBe(200);
      await change({ tenant: tenant.id, person: person.id, conn: connectionId });
      expect((await mcp(tokens.access_token)).status).toBe(401);
    });

    it("aplicativo que saiu da lista: 401", async () => {
      const { tokens } = await connected();
      vi.stubEnv("MCP_ALLOWED_CLIENTS", "https://chatgpt.com");
      resetEnvForTests();
      try {
        expect((await mcp(tokens.access_token)).status).toBe(401);
      } finally {
        vi.unstubAllEnvs();
        resetEnvForTests();
      }
      expect((await mcp(tokens.access_token)).status).toBe(200);
    });

    it("telefone pendente: vale a liberação da organização da conexão, e só a dela", async () => {
      const [{ tenant }, other] = [await assistantWorld(owner), await assistantWorld(owner)];
      const { person } = await memberOf(owner, tenant.id);
      await addMember(owner, other.tenant.id, person, "member");
      const { tokens } = await connect(CLAUDE, person.cookie, { tenantId: tenant.id });
      vi.stubEnv("PHONE_VERIFICATION_REQUIRED", "true");
      resetEnvForTests();
      try {
        expect((await mcp(tokens.access_token)).status).toBe(401);
        await vouchPhone(owner, person.id, other.tenant.id);
        expect((await mcp(tokens.access_token)).status).toBe(401);
        await vouchPhone(owner, person.id, tenant.id);
        expect((await mcp(tokens.access_token)).status).toBe(200);
      } finally {
        vi.unstubAllEnvs();
        resetEnvForTests();
      }
    });

    it("somente leitura continua consultando", async () => {
      const { tokens, tenant } = await connected();
      await owner`update organization set access_mode = 'read_only' where id = ${tenant.id}`;
      expect((await mcp(tokens.access_token)).status).toBe(200);
    });
  });
});

describe("isolamento", () => {
  it("a conexão de uma organização não aparece no escopo da outra", async () => {
    const a = await connected();
    const b = await connected();
    expect((await contextOf(a.tokens.access_token)).organizacao).toBe("Clínica Teste");

    const { withTenant } = await import("@/db/rls");
    const { mcpConnection, mcpTenantSetting } = await import("@/db/schema");
    const seen = await withTenant(a.tenant.id, (tx) => tx.select().from(mcpConnection));
    expect(seen.map(({ id }) => id)).toEqual([a.connectionId]);
    const settings = await withTenant(b.tenant.id, (tx) => tx.select().from(mcpTenantSetting));
    expect(settings.map(({ tenantId }) => tenantId)).toEqual([b.tenant.id]);
  });
});

describe("renovação", () => {
  it("troca o refresh, e o novo funciona", async () => {
    const { tokens } = await connected();
    const response = await renew(CLAUDE, tokens.refresh_token);
    expect(response.status, await response.clone().text()).toBe(200);
    const renewed = await accessTokenOf(response);
    expect(renewed.refresh_token).not.toBe(tokens.refresh_token);
    expect((await mcp(renewed.access_token)).status).toBe(200);
    expect((await renew(CLAUDE, renewed.refresh_token)).status).toBe(200);
  });

  it("três renovações ao mesmo tempo: as três passam, com o mesmo refresh novo", async () => {
    const { tokens } = await connected();
    const responses = await Promise.all([1, 2, 3].map(() => renew(CLAUDE, tokens.refresh_token)));
    expect(responses.map(({ status }) => status)).toEqual([200, 200, 200]);
    const refreshes = await Promise.all(responses.map(async (r) => (await accessTokenOf(r)).refresh_token));
    expect(new Set(refreshes).size).toBe(1);
  });

  it("refresh já trocado, fora da tolerância: cai só aquela conexão", async () => {
    const first = await assistantWorld(owner);
    const second = await assistantWorld(owner);
    await addMember(owner, second.tenant.id, first.person, "member");
    const a = await connect(CLAUDE, first.person.cookie, { tenantId: first.tenant.id });
    const b = await connect(CLAUDE, first.person.cookie, { tenantId: second.tenant.id });
    const renewed = await accessTokenOf(await renew(CLAUDE, a.tokens.refresh_token));
    await ageRotation(a.connectionId);

    const replay = await renew(CLAUDE, a.tokens.refresh_token);
    expect(replay.status).toBe(400);
    expect(await replay.json()).toMatchObject({ error: "invalid_grant" });
    expect(await connectionById(owner, a.connectionId)).toMatchObject({
      status: "revoked",
      revoked_reason: "replay",
    });
    expect((await mcp(renewed.access_token)).status).toBe(401);
    expect((await renew(CLAUDE, renewed.refresh_token)).status).toBe(400);
    // A biblioteca, sozinha, derrubaria esta também.
    expect((await mcp(b.tokens.access_token)).status).toBe(200);
    expect((await renew(CLAUDE, b.tokens.refresh_token)).status).toBe(200);
  });

  it.each(["Bearer ", " ", "\t"])("prefixo %j não fura a contenção", async (prefix) => {
    const { tokens, connectionId } = await connected();
    await renew(CLAUDE, tokens.refresh_token);
    await ageRotation(connectionId);
    for (const send of [renew, revoke]) {
      expect((await send(CLAUDE, `${prefix}${tokens.refresh_token}`)).status).toBe(400);
    }
    expect((await grantsOf(owner, connectionId))?.refresh).toBeGreaterThan(0);
  });

  it("refresh de outro aplicativo não renova", async () => {
    const { tokens } = await connected();
    expect((await renew(CLAUDE_CODE, tokens.refresh_token)).status).toBe(400);
    expect((await mcp(tokens.access_token)).status).toBe(200);
  });

  it("conexão revogada não renova", async () => {
    const { tokens, connectionId } = await connected();
    await revokeConnections({ id: connectionId }, { reason: "user" });
    expect((await renew(CLAUDE, tokens.refresh_token)).status).toBe(400);
    expect(await grantsOf(owner, connectionId)).toEqual({ refresh: 0, consent: 0 });
  });

  it("outro recurso na renovação é recusado", async () => {
    const { tokens } = await connected();
    const response = await renew(CLAUDE, tokens.refresh_token, {
      resource: `${RESOURCE}/outro`,
    });
    expect(response.status).toBe(400);
  });
});

describe("revogação pelo aplicativo", () => {
  it("derruba a conexão, e repetir não muda nada", async () => {
    const { tokens, connectionId } = await connected();
    expect((await revoke(CLAUDE, tokens.refresh_token)).status).toBe(200);
    expect(await connectionById(owner, connectionId)).toMatchObject({
      status: "revoked",
      revoked_reason: "app",
    });
    expect((await mcp(tokens.access_token)).status).toBe(401);
    expect((await connectionById(owner, connectionId))?.revoked_reason).toBe("app");
  });

  it("outro aplicativo não derruba", async () => {
    const { tokens, connectionId } = await connected();
    await revoke(CLAUDE_CODE, tokens.refresh_token);
    expect((await connectionById(owner, connectionId))?.status).toBe("active");
    expect((await renew(CLAUDE, tokens.refresh_token)).status).toBe(200);
  });

  it("refresh já trocado, na rota de revogar, cai só a conexão dele", async () => {
    const { tokens, connectionId, person } = await connected();
    const other = await assistantWorld(owner);
    await addMember(owner, other.tenant.id, person, "member");
    const b = await connect(CLAUDE, person.cookie, { tenantId: other.tenant.id });
    await renew(CLAUDE, tokens.refresh_token);
    await ageRotation(connectionId);

    await revoke(CLAUDE, tokens.refresh_token);
    expect((await connectionById(owner, connectionId))?.status).toBe("revoked");
    expect((await renew(CLAUDE, b.tokens.refresh_token)).status).toBe(200);
  });

  it("refresh trocado há instantes, na tolerância, também derruba só a conexão dele", async () => {
    const { tokens, connectionId, person } = await connected();
    const other = await assistantWorld(owner);
    await addMember(owner, other.tenant.id, person, "member");
    const b = await connect(CLAUDE, person.cookie, { tenantId: other.tenant.id });
    await renew(CLAUDE, tokens.refresh_token);

    expect((await revoke(CLAUDE, tokens.refresh_token)).status).toBe(200);
    expect(await connectionById(owner, connectionId)).toMatchObject({
      status: "revoked",
      revoked_reason: "app",
    });
    expect((await renew(CLAUDE, b.tokens.refresh_token)).status).toBe(200);
  });

  it("token desconhecido não revela nada nem derruba ninguém", async () => {
    const response = await revoke(CLAUDE, "a".repeat(32));
    expect(response.status).toBeLessThan(500);
  });
});

describe("substituição", () => {
  it("só na troca do código: desistir no meio não derruba a que funciona", async () => {
    const { person, tenant, tokens, connectionId } = await connected();
    const request = authorizeRequest(CLAUDE);
    const { code } = await approve(request, person.cookie, { tenantId: tenant.id });
    expect((await mcp(tokens.access_token)).status).toBe(200);

    expect((await exchange(request, code)).status).toBe(200);
    expect(await connectionById(owner, connectionId)).toMatchObject({
      status: "revoked",
      revoked_reason: "replaced",
    });
    expect((await mcp(tokens.access_token)).status).toBe(401);
  });

  it("dois aplicativos da mesma pessoa convivem", async () => {
    const { person, tenant, tokens } = await connected();
    await connect(CLAUDE_CODE, person.cookie, { tenantId: tenant.id });
    expect((await mcp(tokens.access_token)).status).toBe(200);
  });
});

describe("o que derruba as conexões", () => {
  const stateOf = async (id: string) => {
    const row = await connectionById(owner, id);
    return [row?.status, row?.revoked_reason];
  };
  const audited = async (tenantId: string) => {
    const rows = await asOwner(
      owner,
      (tx) => tx<{ action: string; metadata: Record<string, unknown> }[]>`
        select action, metadata from audit_log
        where tenant_id = ${tenantId} and action like 'mcp.%' order by created_at
      `,
    );
    return rows.map(({ action, metadata }) => [action, metadata?.reason]);
  };

  it("trocar a senha, em todas as organizações", async () => {
    const { person, tenant, tokens, connectionId } = await connected();
    const other = await assistantWorld(owner);
    await addMember(owner, other.tenant.id, person, "member");
    const b = await connect(CLAUDE, person.cookie, { tenantId: other.tenant.id });

    const wrong = await call("POST", "/api/auth/change-password", {
      cookie: person.cookie,
      body: { currentPassword: "errada-1234567", newPassword: "Outra-senha-456" },
    });
    expect(wrong.ok).toBe(false);
    expect(await stateOf(connectionId)).toEqual(["active", null]);

    const response = await call("POST", "/api/auth/change-password", {
      cookie: person.cookie,
      body: { currentPassword: "Senha-forte-123", newPassword: "Outra-senha-456" },
    });
    expect(response.status).toBe(200);
    expect(await stateOf(connectionId)).toEqual(["revoked", "password"]);
    expect(await stateOf(b.connectionId)).toEqual(["revoked", "password"]);
    expect((await mcp(tokens.access_token)).status).toBe(401);
    expect(await grantsOf(owner, connectionId)).toEqual({ refresh: 0, consent: 0 });
    expect(await audited(tenant.id)).toEqual([
      ["mcp.connection_authorized", undefined],
      ["mcp.connection_revoked", "password"],
    ]);
  });

  it("sair da equipe: só a daquela organização", async () => {
    const first = await assistantWorld(owner);
    const { person, memberId } = await memberOf(owner, first.tenant.id);
    const second = await assistantWorld(owner);
    await addMember(owner, second.tenant.id, person, "member");
    const a = await connect(CLAUDE, person.cookie, { tenantId: first.tenant.id });
    const b = await connect(CLAUDE, person.cookie, { tenantId: second.tenant.id });

    const removed = await call("DELETE", `/api/team/members/${memberId}`, {
      cookie: first.person.cookie,
    });
    expect(removed.status).toBeLessThan(300);
    expect(await stateOf(a.connectionId)).toEqual(["revoked", "member_removed"]);
    expect(await stateOf(b.connectionId)).toEqual(["active", null]);
  });

  it("a autorização pendente também cai", async () => {
    const { person, tenant } = await assistantWorld(owner);
    const request = authorizeRequest(CLAUDE);
    const { code } = await approve(request, person.cookie, { tenantId: tenant.id });
    await revokeConnections({ userId: person.id }, { reason: "password" });
    expect((await exchange(request, code)).status).toBe(400);
  });

  it("filtro vazio nunca revoga todo mundo", async () => {
    await expect(revokeConnections({}, { reason: "platform" })).rejects.toThrow();
  });
});

describe("LGPD", () => {
  it("a exportação leva as conexões da pessoa, sem token", async () => {
    const { person, tokens } = await connected();
    const other = await connected(CLAUDE_CODE);
    const files = await buildExportFiles({ type: "user", id: person.id });
    const data = files.find(({ name }) => name === "conexoes-de-assistentes.json")?.data.toString();
    expect(JSON.parse(data ?? "[]")).toEqual([
      expect.objectContaining({
        aplicativo: "Claude",
        organizacao: "Clínica Teste",
        situacao: "active",
      }),
    ]);
    expect(data).not.toContain(tokens.refresh_token);
    expect(data).not.toContain(other.connectionId);
  });

  it("anonimizar a pessoa revoga e apaga as concessões", async () => {
    const { person, connectionId, tokens } = await connected();
    const kept = await connected();
    await withPlatformScope("teste", (tx) => eraseUserConnections(tx, person.id));
    expect(await connectionById(owner, connectionId)).toMatchObject({
      status: "revoked",
      revoked_reason: "account_deleted",
    });
    expect(await grantsOf(owner, connectionId)).toEqual({ refresh: 0, consent: 0 });
    expect((await mcp(tokens.access_token)).status).toBe(401);
    expect((await mcp(kept.tokens.access_token)).status).toBe(200);
  });

  it("excluir a organização apaga configuração, conexões e concessões, só dela", async () => {
    const { person, tenant, connectionId } = await connected();
    const kept = await connected();
    await withPlatformScope("teste", (tx) => purgeTenantConnections(tx, tenant.id));
    expect(await connectionsOf(owner, person.id)).toEqual([]);
    expect(await grantsOf(owner, connectionId)).toEqual({ refresh: 0, consent: 0 });
    const settings = await asOwner(
      owner,
      (tx) => tx`select 1 from mcp_tenant_setting where tenant_id = ${tenant.id}`,
    );
    expect(settings).toHaveLength(0);
    expect((await mcp(kept.tokens.access_token)).status).toBe(200);
  });
});

describe("retenção", () => {
  it("apaga a pendente vencida, a revogada antiga e o cliente registrado sem conexão", async () => {
    const { person, tenant, connectionId, tokens } = await connected();
    await approve(authorizeRequest(CLAUDE_CODE), person.cookie, { tenantId: tenant.id });
    const [, stale] = await connectionsOf(owner, person.id);
    const old = await connected();
    await revokeConnections({ id: old.connectionId }, { reason: "user" });
    const recent = await connected();
    await revokeConnections({ id: recent.connectionId }, { reason: "user" });
    await asOwner(owner, async (tx) => {
      await tx`update mcp_connection set created_at = now() - interval '11 minutes' where id = ${stale.id}`;
      await tx`update mcp_connection set revoked_at = now() - interval '91 days' where id = ${old.connectionId}`;
    });
    const orphan = `teste-dcr-${randomUUID()}`;
    const fresh = `teste-dcr-${randomUUID()}`;
    await owner`
      insert into oauth_client (client_id, redirect_uris, created_at) values
        (${orphan}, ${["https://grok.com/volta"]}, now() - interval '25 hours'),
        (${fresh}, ${["https://grok.com/volta"]}, now())
    `;

    const result = await pruneOldData();
    expect(result.mcpConnections).toBeGreaterThanOrEqual(2);
    expect(await connectionById(owner, stale.id)).toBeUndefined();
    expect(await grantsOf(owner, stale.id)).toEqual({ refresh: 0, consent: 0 });
    expect(await connectionById(owner, old.connectionId)).toBeUndefined();
    expect(await connectionById(owner, recent.connectionId)).toBeDefined();
    expect((await connectionById(owner, connectionId))?.status).toBe("active");
    expect((await mcp(tokens.access_token)).status).toBe(200);
    expect((await renew(CLAUDE, tokens.refresh_token)).status).toBe(200);

    const clients = await owner<{ client_id: string }[]>`
      select client_id from oauth_client where client_id in ${owner([orphan, fresh, CLAUDE])}
    `;
    expect(clients.map(({ client_id }) => client_id).sort()).toEqual([CLAUDE, fresh].sort());
    await dropClients(owner, [fresh]);
  });
});
