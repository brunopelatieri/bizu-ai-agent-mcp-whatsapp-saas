import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "@/lib/env";
import { getAuth, resetAuthForTests } from "@/lib/auth/server";
import { APP_ORIGIN, call, cleanUp, connectOwner } from "./tenant-helpers";
import {
  assistantWorld,
  authorizeRequest,
  CLAUDE,
  connect,
  connectionById,
  mcp,
  raw,
  renew,
  fakeTransport,
} from "./mcp-helpers";

/** Com `MCP_ENABLED` desligado nada do módulo responde, e o que já foi autorizado não funciona. */

let owner: postgres.Sql;
let cookie: string;
let connection: Awaited<ReturnType<typeof connect>>;

const setEnabled = (value: string) => {
  vi.stubEnv("MCP_ENABLED", value);
  resetEnvForTests();
  resetAuthForTests();
};

beforeAll(async () => {
  owner = connectOwner();
  await fakeTransport();
  const world = await assistantWorld(owner);
  cookie = world.person.cookie;
  connection = await connect(CLAUDE, cookie, { tenantId: world.tenant.id });
  setEnabled("false");
});

afterAll(async () => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  resetAuthForTests();
  await cleanUp(owner);
  await owner.end();
});

describe("módulo desligado", () => {
  it.each<[string, string]>([
    ["POST", "/api/mcp"],
    ["GET", "/api/mcp"],
    ["GET", "/.well-known/oauth-protected-resource"],
    ["GET", "/.well-known/oauth-protected-resource/api/mcp"],
    ["GET", "/.well-known/oauth-authorization-server/api/auth"],
    ["GET", "/api/auth/.well-known/oauth-authorization-server"],
    ["GET", "/api/auth/jwks"],
    ["GET", "/api/auth/token"],
    ["POST", "/api/auth/oauth2/token"],
    ["POST", "/api/auth/oauth2/revoke"],
    ["POST", "/api/auth/oauth2/register"],
    ["POST", "/api/auth/oauth2/consent"],
  ])("%s %s: 404", async (method, path) => {
    const response = await raw(method, path, {
      headers: { Cookie: cookie, Origin: APP_ORIGIN, "Content-Type": "application/json" },
      body: method === "POST" ? "{}" : undefined,
    });
    expect(response.status).toBe(404);
  });

  it("authorize e o aceite: 404", async () => {
    const { query } = authorizeRequest(CLAUDE);
    expect((await call("GET", `/api/auth/oauth2/authorize?${query}`, { cookie })).status).toBe(404);
    expect(
      (await call("POST", "/api/me/assistants/authorization", { cookie, body: {} })).status,
    ).toBe(404);
  });

  it.each<[string, string]>([
    ["GET", "/api/me/assistants/authorization?request=x"],
    ["GET", "/api/me/assistants/connections"],
    ["DELETE", "/api/me/assistants/connections/00000000-0000-4000-8000-000000000000"],
    ["GET", "/api/assistants/settings"],
    ["PUT", "/api/assistants/settings"],
    ["GET", "/api/assistants/connections"],
    ["GET", "/api/admin/assistants"],
    ["DELETE", "/api/admin/assistants/connections/00000000-0000-4000-8000-000000000000"],
  ])("gestão, %s %s: 404", async (method, path) => {
    expect((await call(method, path, { cookie })).status).toBe(404);
  });

  it("/api/me diz que o módulo está desligado", async () => {
    const me = (await (await call("GET", "/api/me", { cookie })).json()) as {
      modules: { mcp: boolean };
    };
    expect(me.modules).toEqual({ mcp: false });
  });

  it("o token que já existe não vale, e a conexão continua registrada", async () => {
    expect((await mcp(connection.tokens.access_token)).status).toBe(404);
    expect((await renew(CLAUDE, connection.tokens.refresh_token)).status).toBe(404);
    expect((await connectionById(owner, connection.connectionId))?.status).toBe("active");
  });

  it("nenhuma rota do provedor existe na instância", () => {
    const paths = Object.values(getAuth().api).map((endpoint) => (endpoint as { path?: string }).path);
    expect(paths.filter((path) => path?.includes("oauth2") || path === "/jwks")).toEqual([]);
  });

  it("trocar a senha com o módulo desligado revoga do mesmo jeito: religar não devolve acesso", async () => {
    const response = await call("POST", "/api/auth/change-password", {
      cookie,
      body: { currentPassword: "Senha-forte-123", newPassword: "Outra-senha-456" },
    });
    expect(response.status).toBe(200);
    expect(await connectionById(owner, connection.connectionId)).toMatchObject({
      status: "revoked",
      revoked_reason: "password",
    });

    setEnabled("true");
    expect((await mcp(connection.tokens.access_token)).status).toBe(401);
    setEnabled("false");
  });

  it("só o texto `true` liga", () => {
    for (const value of ["", "false"]) {
      setEnabled(value);
      expect(Object.keys(getAuth().api)).not.toContain("getJwks");
    }
    setEnabled("false");
  });
});
