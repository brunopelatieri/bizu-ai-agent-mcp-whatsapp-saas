import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agentSlotLockKey } from "@/lib/agents/usage-store";
import type { AgentSettingsView } from "@/lib/schemas/agent";
import { createAgent, createAgentOrg, enableBody, jsonAs, setPlan } from "./agent-helpers";
import { removeTenants } from "./ai-helpers";
import { bodyOf } from "./billing-helpers";
import { call, connectOwner, type TestUser } from "./tenant-helpers";

/** Feature `agents`, limite `agents` (ausente é zero), corrida e organização em somente leitura. */

describe("limites do plano dos agentes", () => {
  let owner: postgres.Sql;
  const tenants: string[] = [];

  async function org(options?: Parameters<typeof createAgentOrg>[1]) {
    const created = await createAgentOrg(owner, options);
    tenants.push(created.tenantId);
    return created;
  }

  const send = (user: TestUser, method: string, path: string, body?: unknown) =>
    call(method, `/api/agents${path}`, { cookie: user.cookie, body });
  const create = (user: TestUser) => send(user, "POST", "", { name: "Mais um" });

  beforeAll(() => {
    owner = connectOwner();
  });

  afterAll(async () => {
    await removeTenants(owner, tenants);
    await owner.end();
  });

  it("sem a feature no plano, o cadastro é FEATURE_NOT_IN_PLAN; a configuração abre", async () => {
    const { boss } = await org({ features: [], limits: { agents: 5 }, enabled: false });
    expect((await send(boss, "PUT", "/settings", enableBody())).status).toBe(200);

    for (const response of [
      await send(boss, "GET", ""),
      await create(boss),
      await send(boss, "GET", "/usage"),
    ]) {
      expect(response.status).toBe(403);
      expect(await bodyOf(response)).toMatchObject({ code: "FEATURE_NOT_IN_PLAN" });
    }
    const view = await jsonAs<AgentSettingsView>(await send(boss, "GET", "/settings"));
    expect(view.features.agents).toBe(false);
  });

  it("limite ausente vale zero", async () => {
    const { boss } = await org({ limits: {} });

    const response = await create(boss);

    expect(response.status).toBe(403);
    expect(await bodyOf(response)).toMatchObject({ code: "PLAN_LIMIT_REACHED" });
  });

  it("conta os não arquivados: criar, duplicar e restaurar respeitam o limite", async () => {
    const { boss } = await org({ limits: { agents: 1 } });
    const first = await createAgent(boss);

    for (const response of [
      await create(boss),
      await send(boss, "POST", `/${first}/duplicate`),
    ]) {
      expect(await bodyOf(response)).toMatchObject({ code: "PLAN_LIMIT_REACHED" });
    }

    await send(boss, "POST", `/${first}/archive`);
    const second = await createAgent(boss);
    const restored = await send(boss, "POST", `/${first}/restore`);
    expect(await bodyOf(restored)).toMatchObject({ code: "PLAN_LIMIT_REACHED" });

    await send(boss, "DELETE", `/${second}`);
    expect((await send(boss, "POST", `/${first}/restore`)).status).toBe(200);

    const usage = await bodyOf(await send(boss, "GET", "/usage"));
    expect(usage).toMatchObject({ agents: { used: 1, limit: 1 }, runs: { used: 0, limit: 0 } });
  });

  it("duas criações ao mesmo tempo não passam juntas pela última vaga", async () => {
    const { boss, tenantId } = await org({ limits: { agents: 1 } });
    let pending: Promise<Response[]> | undefined;

    await owner.begin(async (tx) => {
      // A mesma trava da criação: as duas requisições esperam aqui, juntas.
      await tx`select pg_advisory_xact_lock(hashtextextended(${agentSlotLockKey(tenantId)}, 0))`;
      pending = Promise.all([create(boss), create(boss)]);
      await new Promise((resolve) => setTimeout(resolve, 1_500));
    });
    const statuses = (await (pending as Promise<Response[]>)).map(({ status }) => status);

    expect(statuses.sort()).toEqual([201, 403]);
  });

  it("em somente leitura, não cria nem edita, mas arquiva, exclui e desliga", async () => {
    const { boss, tenantId } = await org({ limits: { agents: 3 } });
    const archived = await createAgent(boss);
    const removed = await createAgent(boss);
    await owner.begin(async (tx) => {
      await tx`select set_config('app.bypass_tenant', 'on', true)`;
      await tx`update organization set access_mode = 'read_only' where id = ${tenantId}`;
    });

    for (const [method, path, body] of [
      ["POST", "", { name: "Não" }],
      ["PATCH", `/${archived}`, { name: "Não" }],
      ["POST", `/${archived}/duplicate`],
      ["PUT", "/settings", { writeEnabled: false }],
    ] as const) {
      const response = await send(boss, method, path, body);
      expect([path, response.status]).toEqual([path, 403]);
      expect(await bodyOf(response)).toMatchObject({ code: "TENANT_READ_ONLY" });
    }

    expect((await send(boss, "GET", "")).status).toBe(200);
    expect((await send(boss, "POST", `/${archived}/archive`)).status).toBe(200);
    expect((await send(boss, "DELETE", `/${removed}`)).status).toBe(200);
    expect((await send(boss, "POST", "/settings/disable")).status).toBe(200);
  });

  it("quando o plano perde a feature, o módulo fecha mesmo com os agentes ligados", async () => {
    const { boss, tenantId } = await org();
    await createAgent(boss);
    await setPlan(owner, tenantId, { features: [], limits: {} });

    const response = await send(boss, "GET", "");

    expect(await bodyOf(response)).toMatchObject({ code: "FEATURE_NOT_IN_PLAN" });
  });
});
