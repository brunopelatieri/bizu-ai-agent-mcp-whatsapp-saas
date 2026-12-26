import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { play, runningOrg, type RunningOrg, runOnce, script } from "./agent-run-helpers";
import { clearAi, overrideEnv } from "./ai-helpers";
import { makePlatformUser } from "./billing-helpers";
import { applyCookies } from "./security-helpers";
import { call, cleanUp, connectOwner } from "./tenant-helpers";

/** O suporte personificado não roda agente nem lê o que as pessoas consultaram por um (A41). */

let owner: postgres.Sql;
let org: RunningOrg;
let restoreEnv = () => {};

beforeAll(async () => {
  owner = connectOwner();
  restoreEnv = overrideEnv({ AI_OPENROUTER_API_KEY: "chave-de-teste", AI_RATE_PER_MIN: 1000 });
  org = await runningOrg(owner);
}, 60_000);

afterAll(async () => {
  restoreEnv();
  setAiProvidersForTests(undefined);
  await clearAi();
  await cleanUp(owner);
  await owner.end();
});

describe("sessão personificada", () => {
  it("nada roda e nenhuma leitura de execução responde", async () => {
    script([{ text: "Oi." }]);
    const { runId } = await runOnce(org.boss, org.agentId);
    const support = await makePlatformUser(owner, "platform_support");
    const grant = await call("POST", "/api/tenant/support-grant", {
      cookie: org.boss.cookie,
      body: { hours: 1 },
    });
    expect(grant.status).toBe(201);
    const entered = await call("POST", "/api/admin/impersonate", {
      cookie: support.cookie,
      body: { userId: org.boss.id, tenantId: org.tenantId },
    });
    expect(entered.status, await entered.clone().text()).toBe(200);
    const cookie = applyCookies(support.cookie, entered);
    const provider = script([{ text: "não" }]);

    // O cadastro continua legível: a sessão é mesmo a personificada, e não uma sem acesso.
    expect((await call("GET", `/api/agents/${org.agentId}`, { cookie })).status).toBe(200);
    for (const [method, path, body] of [
      ["GET", "/api/agents/runs"],
      ["GET", `/api/agents/runs/${runId}`],
      ["POST", `/api/agents/runs/${runId}/stop`],
      ["DELETE", `/api/agents/runs/${runId}/content`],
      ["POST", `/api/agents/${org.agentId}/playground/preview`, { version: "active" }],
    ] as const) {
      const response = await call(method, path, { cookie, body });
      expect([path, response.status]).toEqual([path, 403]);
      expect(await response.json()).toMatchObject({ code: "IMPERSONATION_BLOCKED" });
    }
    expect((await play({ ...org.boss, cookie }, org.agentId)).status).toBe(403);
    expect(provider.calls).toHaveLength(0);
  });
});
