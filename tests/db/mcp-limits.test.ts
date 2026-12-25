import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "@/lib/env";
import { databaseLimitSource } from "@/lib/billing/limits";
import { APP_ORIGIN, call, cleanUp, connectOwner } from "./tenant-helpers";
import {
  answer,
  approve,
  asOwner,
  assistantWorld,
  authorizeRequest,
  callContext,
  CHATGPT,
  CLAUDE,
  CLAUDE_CODE,
  connect,
  connectionsOf,
  dropPlans,
  listTools,
  mcp,
  memberOf,
  openAuthorize,
  raw,
  renew,
  rpc,
  signedRequest,
  fakeTransport,
  givePlan,
  type World,
} from "./mcp-helpers";

/** Limite do plano (`mcp_connections`) e limites de volume, por conexão e por credencial. */

let owner: postgres.Sql;

beforeAll(async () => {
  owner = connectOwner();
  await fakeTransport();
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
});

afterAll(async () => {
  await cleanUp(owner);
  await dropPlans(owner);
  await owner.end();
});

async function worldWithLimit(limit: number | null): Promise<World> {
  const world = await assistantWorld(owner);
  await givePlan(owner, world.tenant.id, { limit });
  return world;
}

async function tryApprove(clientId: string, cookie: string, tenantId: string) {
  const request = authorizeRequest(clientId);
  const response = await answer(await signedRequest(request, cookie), cookie, { tenantId });
  return { status: response.status, body: (await response.json()) as { code?: string } };
}

describe("limite do plano", () => {
  it("a tela de assinatura mostra o uso, só quando o plano dá um número", async () => {
    const limited = await worldWithLimit(3);
    await connect(CLAUDE, limited.person.cookie, { tenantId: limited.tenant.id });
    const unlimited = await worldWithLimit(null);

    const usage = async (cookie: string) => {
      const response = await call("GET", "/api/billing/subscription", { cookie });
      expect(response.status).toBe(200);
      return ((await response.json()) as { assistantConnections: unknown }).assistantConnections;
    };
    expect(await usage(limited.person.cookie)).toEqual({ used: 1, limit: 3 });
    expect(await usage(unlimited.person.cookie)).toBeNull();

    vi.stubEnv("MCP_ENABLED", "false");
    resetEnvForTests();
    expect(await usage(limited.person.cookie)).toBeNull();
  });

  it("conta as ativas e as que esperam o aplicativo", async () => {
    const { person, tenant } = await worldWithLimit(2);
    await connect(CLAUDE, person.cookie, { tenantId: tenant.id });
    // Autorizada, sem o aplicativo ter trocado o código: também ocupa lugar.
    await approve(authorizeRequest(CHATGPT), person.cookie, { tenantId: tenant.id });
    expect(await databaseLimitSource.used(tenant.id, "mcp_connections", {})).toBe(2);

    const refused = await tryApprove(CLAUDE_CODE, person.cookie, tenant.id);
    expect(refused).toMatchObject({ status: 403, body: { code: "PLAN_LIMIT_REACHED" } });
    expect(await connectionsOf(owner, person.id)).toHaveLength(2);
  });

  it("a autorização vencida deixa de contar", async () => {
    const { person, tenant } = await worldWithLimit(1);
    await approve(authorizeRequest(CLAUDE), person.cookie, { tenantId: tenant.id });
    await asOwner(
      owner,
      (tx) => tx`
        update mcp_connection set created_at = now() - interval '11 minutes'
        where tenant_id = ${tenant.id}
      `,
    );
    expect((await tryApprove(CHATGPT, person.cookie, tenant.id)).status).toBe(200);
  });

  it("substituir a própria conexão não conta duas vezes, mesmo com o plano cheio", async () => {
    const { person, tenant } = await worldWithLimit(1);
    const first = await connect(CLAUDE, person.cookie, { tenantId: tenant.id });
    const second = await connect(CLAUDE, person.cookie, { tenantId: tenant.id });

    expect((await connectionsOf(owner, person.id)).map((row) => [row.id, row.status])).toEqual([
      [first.connectionId, "revoked"],
      [second.connectionId, "active"],
    ]);
  });

  it("a conexão de outra pessoa conta, mesmo no mesmo aplicativo", async () => {
    const { person, tenant } = await worldWithLimit(1);
    const { person: colleague } = await memberOf(owner, tenant.id);
    await connect(CLAUDE, person.cookie, { tenantId: tenant.id });
    expect(await tryApprove(CLAUDE, colleague.cookie, tenant.id)).toMatchObject({
      body: { code: "PLAN_LIMIT_REACHED" },
    });
  });

  it("duas pessoas na última vaga: só uma passa", async () => {
    const { person, tenant } = await worldWithLimit(1);
    const { person: colleague } = await memberOf(owner, tenant.id);
    const results = await Promise.all([
      tryApprove(CLAUDE, person.cookie, tenant.id),
      tryApprove(CLAUDE, colleague.cookie, tenant.id),
    ]);
    expect(results.map(({ status }) => status).sort()).toEqual([200, 403]);
  });

  it("zero não deixa nenhuma; sem valor no plano, não há limite", async () => {
    const none = await worldWithLimit(0);
    expect((await tryApprove(CLAUDE, none.person.cookie, none.tenant.id)).status).toBe(403);
    const free = await worldWithLimit(null);
    expect((await tryApprove(CLAUDE, free.person.cookie, free.tenant.id)).status).toBe(200);
  });
});

describe("volume", () => {
  const envLimit = (values: Record<string, string>) => {
    for (const [name, value] of Object.entries(values)) vi.stubEnv(name, value);
    resetEnvForTests();
  };

  it("/api/mcp: três vezes MCP_RATE_PER_MIN por conexão, e uma não gasta a da outra", async () => {
    const a = await assistantWorld(owner);
    const b = await assistantWorld(owner);
    const first = await connect(CLAUDE, a.person.cookie, { tenantId: a.tenant.id });
    const second = await connect(CLAUDE, b.person.cookie, { tenantId: b.tenant.id });
    envLimit({ MCP_RATE_PER_MIN: "2" });

    const statuses: number[] = [];
    for (let i = 0; i < 7; i++) statuses.push((await mcp(first.tokens.access_token)).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 200, 429]);

    const refused = await mcp(first.tokens.access_token);
    expect(Number(refused.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await mcp(second.tokens.access_token)).status).toBe(200);
  });

  it("chamadas de ferramenta: MCP_RATE_PER_MIN por conexão", async () => {
    const { person, tenant } = await assistantWorld(owner);
    const { tokens } = await connect(CLAUDE, person.cookie, { tenantId: tenant.id });
    envLimit({ MCP_RATE_PER_MIN: "2" });

    const outcomes: boolean[] = [];
    for (let i = 0; i < 3; i++) {
      const response = await mcp(tokens.access_token, callContext);
      const result = await rpc<{ isError?: boolean }>(response);
      outcomes.push(result.isError ?? false);
    }
    expect(outcomes).toEqual([false, false, true]);
    // Listar não é chamar ferramenta.
    expect((await mcp(tokens.access_token, listTools)).status).toBe(200);
  });

  it("token: 10 por minuto por credencial apresentada, venha de onde vier", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await renew(CLAUDE, "refresh-inventado")).status);
    expect(statuses.slice(0, 10).every((status) => status === 400)).toBe(true);
    expect(statuses[10]).toBe(429);
    expect((await renew(CLAUDE, "outro-refresh")).status).toBe(400);
  });

  it("authorize: 30 por minuto por pessoa", async () => {
    const { person } = await assistantWorld(owner);
    let last = 0;
    for (let i = 0; i < 31; i++) {
      last = (await openAuthorize(authorizeRequest(CLAUDE), person.cookie)).status;
    }
    expect(last).toBe(429);
  });

  it("aplicativo que ainda não se conhece: 5 por minuto por IP", async () => {
    const newApp = () =>
      authorizeRequest(`https://claude.ai/novo/${crypto.randomUUID()}`, {
        redirect_uri: "https://claude.ai/volta",
      });
    const open = () =>
      raw(
        "GET",
        `/api/auth/oauth2/authorize?${newApp().query}`,
        { headers: { "X-Forwarded-For": "10.99.1.1", Origin: APP_ORIGIN } },
      );
    const statuses: number[] = [];
    for (let i = 0; i < 6; i++) statuses.push((await open()).status);
    expect(statuses[5]).toBe(429);
    expect(statuses.slice(0, 5)).not.toContain(429);
  });

  it("metadados: 60 por minuto por IP", async () => {
    let last = 0;
    for (let i = 0; i < 61; i++) {
      last = (
        await raw("GET", "/.well-known/oauth-protected-resource", {
          headers: { "X-Forwarded-For": "10.99.1.2" },
        })
      ).status;
    }
    expect(last).toBe(429);
  });

  it("corpo acima de 1 MB: 413", async () => {
    const { person, tenant } = await assistantWorld(owner);
    const { tokens } = await connect(CLAUDE, person.cookie, { tenantId: tenant.id });
    const body = JSON.stringify({ ...listTools, params: { x: "a".repeat(1024 * 1024) } });
    const response = await mcp(tokens.access_token, JSON.parse(body), {
      "Content-Length": String(body.length),
    });
    expect(response.status).toBe(413);
  });
});
