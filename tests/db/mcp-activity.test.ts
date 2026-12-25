import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "@/lib/env";
import type { AssistantActivityPage } from "@/lib/schemas/assistants";
import {
  assistantWorld,
  asOwner,
  CHATGPT,
  CLAUDE,
  callContext,
  connect,
  fakeTransport,
  mcp,
  memberOf,
  raw,
  rpc,
} from "./mcp-helpers";
import { call, cleanUp, connectOwner } from "./tenant-helpers";

/** "Atividade dos assistentes": o que cada um vê, e o que nunca aparece. */

let owner: postgres.Sql;

beforeAll(async () => {
  owner = connectOwner();
  await fakeTransport();
});

afterAll(async () => {
  await cleanUp(owner);
  await owner.end();
});

const PATH = "/api/assistants/activity";

async function activity(cookie: string, query = "") {
  const response = await call("GET", `${PATH}${query}`, { cookie });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as AssistantActivityPage;
}

describe("GET /api/assistants/activity", () => {
  it("mostra as chamadas da organização, sem argumento nem resultado, e filtra", async () => {
    const { person, tenant } = await assistantWorld(owner);
    const claude = await connect(CLAUDE, person.cookie, { tenantId: tenant.id });
    const chatgpt = await connect(CHATGPT, person.cookie, { tenantId: tenant.id });
    // A resposta pode ser um evento: a chamada só terminou quando o corpo foi lido.
    await rpc(await mcp(claude.tokens.access_token, callContext));
    await rpc(
      await mcp(chatgpt.tokens.access_token, {
        ...callContext,
        params: { name: "listar_equipe", arguments: { pagina: 1 } },
      }),
    );

    const all = await activity(person.cookie);
    expect(all).toMatchObject({ total: 2, page: 1, pageSize: 25 });
    expect(all.items[0]).toEqual({
      id: expect.any(String),
      tool: "listar_equipe",
      title: "Listar equipe",
      category: "read",
      outcome: "ok",
      createdAt: expect.any(String),
      connectionId: chatgpt.connectionId,
      app: "ChatGPT",
      person: expect.any(String),
    });

    const one = await activity(person.cookie, `?connection=${claude.connectionId}`);
    expect(one.items.map(({ tool, app }) => [tool, app])).toEqual([["contexto_da_conexao", "Claude"]]);

    await asOwner(
      owner,
      (tx) => tx`
        update tool_call set created_at = now() - interval '8 days'
        where via_id = ${claude.connectionId}
      `,
    );
    expect((await activity(person.cookie, "?period=7")).total).toBe(1);
    expect((await activity(person.cookie, "?period=30")).total).toBe(2);
    expect((await activity(person.cookie, "?page=2")).items).toEqual([]);
  });

  it("não mostra a de outra organização, nem pelo id da conexão, nem a do chat", async () => {
    const [mine, other] = [await assistantWorld(owner), await assistantWorld(owner)];
    const { tokens, connectionId } = await connect(CLAUDE, other.person.cookie, {
      tenantId: other.tenant.id,
    });
    await rpc(await mcp(tokens.access_token, callContext));
    await asOwner(
      owner,
      (tx) => tx`
        insert into tool_call (tenant_id, via, via_id, tool, category, outcome, duration_ms)
        values (${mine.tenant.id}, 'assistant', gen_random_uuid(), 'x', 'read', 'ok', 1)
      `,
    );
    expect((await activity(mine.person.cookie)).total).toBe(0);
    expect((await activity(mine.person.cookie, `?connection=${connectionId}`)).total).toBe(0);
  });

  it("só o owner; administrador e colaborador, 403; sem sessão ou com token OAuth, 401", async () => {
    const { person, tenant } = await assistantWorld(owner);
    for (const role of ["admin", "member"]) {
      const { person: colleague } = await memberOf(owner, tenant.id, role);
      expect((await call("GET", PATH, { cookie: colleague.cookie })).status, role).toBe(403);
    }
    expect((await call("GET", PATH)).status).toBe(401);

    const { tokens } = await connect(CLAUDE, person.cookie, { tenantId: tenant.id });
    const headers = { Authorization: `Bearer ${tokens.access_token}` };
    expect((await raw("GET", PATH, { headers })).status).toBe(401);
  });

  it("entrada inválida: 400; módulo desligado: 404", async () => {
    const { person } = await assistantWorld(owner);
    for (const query of ["?connection=x", "?period=1", "?page=0"]) {
      expect((await call("GET", PATH + query, { cookie: person.cookie })).status, query).toBe(400);
    }
    vi.stubEnv("MCP_ENABLED", "false");
    resetEnvForTests();
    try {
      expect((await call("GET", PATH, { cookie: person.cookie })).status).toBe(404);
    } finally {
      vi.unstubAllEnvs();
      resetEnvForTests();
    }
  });
});
