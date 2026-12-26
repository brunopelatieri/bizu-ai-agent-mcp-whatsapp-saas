import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { api } from "@/api/app";
import { runAs, type ToolPrincipal } from "@/lib/auth/principal";
import { getAuth } from "@/lib/auth/server";
import { INBOX_WRITABLE } from "@/lib/tools/routes";
import { call, cleanUp, connectOwner } from "./tenant-helpers";
import { assistantWorld, CLAUDE, connect, memberOf, fakeTransport, type World } from "./mcp-helpers";

/** O principal só nasce em processo, e as guardas o tratam como a pessoa, menos onde o negam. */

let owner: postgres.Sql;
let world: World;
let other: World;
let accessToken: string;

beforeAll(async () => {
  owner = connectOwner();
  await fakeTransport();
  world = await assistantWorld(owner);
  other = await assistantWorld(owner, "Outra");
  accessToken = (await connect(CLAUDE, world.person.cookie, { tenantId: world.tenant.id })).tokens
    .access_token;
});

afterAll(async () => {
  await cleanUp(owner);
  await owner.end();
});

const principal = (changes: Partial<ToolPrincipal> = {}): ToolPrincipal => ({
  via: "mcp",
  viaId: "conexao-de-teste",
  budgetKey: "conexao-de-teste",
  userId: world.person.id,
  scope: "tenant",
  tenantId: world.tenant.id,
  ...changes,
});

/** Como o despachante chamará: em processo, sem cookie. */
const as = (who: ToolPrincipal, method: string, path: string, body?: unknown) =>
  runAs(who, () =>
    api.request(path, {
      method,
      headers: body === undefined ? {} : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );

describe("token OAuth nunca é sessão", () => {
  it.each(["/api/me", "/api/customers", "/api/tenant", "/api/admin/tenants", "/api/portal/me"])(
    "Bearer em %s: 401",
    async (path) => {
      const response = await api.request(path, {
        headers: { Authorization: `Bearer ${accessToken}` },
      });
      expect(response.status).toBe(401);
    },
  );

  it("o Better Auth não vê sessão no token", async () => {
    const headers = new Headers({ Authorization: `Bearer ${accessToken}` });
    expect(await getAuth().api.getSession({ headers })).toBeNull();
    const forged = new Headers({ Cookie: `bizu.session_token=${accessToken}` });
    expect(await getAuth().api.getSession({ headers: forged })).toBeNull();
  });

  it("nenhum cabeçalho ou parâmetro cria principal", async () => {
    const response = await api.request("/api/me?principal=mcp&viaId=x", {
      headers: {
        "X-Principal": JSON.stringify(principal()),
        "X-User-Id": world.person.id,
        "X-Tenant-Id": world.tenant.id,
      },
    });
    expect(response.status).toBe(401);
  });
});

describe("requireAuth com principal", () => {
  it("responde como a pessoa, na organização do principal", async () => {
    const response = await as(principal(), "GET", "/api/me");
    expect(response.status).toBe(200);
    const { user } = (await response.json()) as {
      user: { id: string; activeTenant: { id: string } };
    };
    expect(user.id).toBe(world.person.id);
    expect(user.activeTenant.id).toBe(world.tenant.id);
  });

  it("o principal vence o cookie: não mistura duas pessoas", async () => {
    const response = await runAs(principal(), () =>
      call("GET", "/api/me", { cookie: other.person.cookie }),
    );
    const { user } = (await response.json()) as { user: { id: string } };
    expect(user.id).toBe(world.person.id);
  });

  it("não vaza para depois nem para o pedido ao lado", async () => {
    const [inside, outside] = await Promise.all([
      as(principal(), "GET", "/api/me"),
      api.request("/api/me"),
    ]);
    expect(inside.status).toBe(200);
    expect(outside.status).toBe(401);
    expect((await api.request("/api/me")).status).toBe(401);
  });

  it("organização de que a pessoa não faz parte: recusada", async () => {
    const response = await as(principal({ tenantId: other.tenant.id }), "GET", "/api/customers");
    expect(response.status).toBe(403);
  });

  it("conta banida, inexistente ou do portal: 401", async () => {
    const { person } = await memberOf(owner, world.tenant.id);
    const banned = principal({ userId: person.id });
    expect((await as(banned, "GET", "/api/me")).status).toBe(200);
    await owner`update "user" set banned = true where id = ${person.id}`;
    expect((await as(banned, "GET", "/api/me")).status).toBe(401);

    const ghost = principal({ userId: "00000000-0000-4000-8000-000000000000" });
    expect((await as(ghost, "GET", "/api/me")).status).toBe(401);
    expect((await as(principal({ scope: "portal" }), "GET", "/api/me")).status).toBe(401);
    expect((await as(principal({ tenantId: null }), "GET", "/api/me")).status).toBe(401);
  });

  it("e-mail não verificado: 403, como na tela", async () => {
    const { person } = await memberOf(owner, world.tenant.id);
    await owner`update "user" set email_verified = false where id = ${person.id}`;
    const response = await as(principal({ userId: person.id }), "GET", "/api/me");
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: "EMAIL_NOT_VERIFIED" });
  });

  it("a permissão é a do papel, relida a cada chamada", async () => {
    const { person, memberId } = await memberOf(owner, world.tenant.id, "admin");
    const who = principal({ userId: person.id });
    expect((await as(who, "GET", "/api/team")).status).toBe(200);
    await owner`delete from member where id = ${memberId}`;
    expect((await as(who, "GET", "/api/team")).status).toBe(403);
  });
});

describe("o que o principal nunca alcança", () => {
  const denied = { code: "ASSISTANT_NOT_ALLOWED" };

  it("/api/admin/* pela conexão de organização, mesmo pelo proprietário da plataforma com 2FA", async () => {
    await owner`
      update "user" set role = 'platform_owner', two_factor_enabled = true
      where id = ${world.person.id}
    `;
    try {
      // O da plataforma lê o que está em `PLATFORM_READABLE`: `mcp-platform.test.ts`.
      for (const [method, path] of [
        ["GET", "/api/admin/tenants"],
        ["GET", "/api/admin/users"],
        ["GET", "/api/admin/plans"],
        ["POST", "/api/admin/plans"],
      ]) {
        const response = await as(principal(), method, path, method === "POST" ? {} : undefined);
        expect(response.status, `${method} ${path}`).toBe(403);
        expect(await response.json()).toMatchObject(denied);
      }
    } finally {
      await owner`
        update "user" set role = 'user', two_factor_enabled = false where id = ${world.person.id}
      `;
    }
  });

  it("dado de organização pela conexão da plataforma", async () => {
    const response = await as(
      principal({ scope: "platform", tenantId: null }),
      "GET",
      "/api/customers",
    );
    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject(denied);
  });

  it("na caixa de entrada, grava só o que está em INBOX_WRITABLE: enviar nunca", async () => {
    const writes = api.routes.filter(
      ({ method, path }) =>
        ["POST", "PUT", "PATCH", "DELETE"].includes(method) && path.startsWith("/api/inbox/") && !path.includes("*"),
    );
    const routes = [...new Set(writes.map(({ method, path }) => `${method} ${path}`))];
    expect(routes.length).toBeGreaterThan(INBOX_WRITABLE.length);
    const open: string[] = [];
    for (const route of routes) {
      const [method, path] = route.split(" ") as [string, string];
      const response = await as(principal(), method, path.replace(/:\w+/g, randomUUID()), {});
      const { code } = (await response.json()) as { code?: string };
      if (code !== denied.code) open.push(route);
      else expect(response.status, route).toBe(403);
    }
    expect(open.sort()).toEqual([...INBOX_WRITABLE].sort());
  });

  it("o que a personificação também não faz, inclusive autorizar outro assistente", async () => {
    for (const [method, path, body] of [
      ["POST", "/api/me/assistants/authorization", {}],
      ["DELETE", "/api/tenant", {}],
      ["POST", "/api/billing/checkout", {}],
    ] as const) {
      const response = await as(principal(), method, path, body);
      expect(response.status, `${method} ${path}`).toBe(403);
      expect(await response.json()).toMatchObject(denied);
    }
  });
});
