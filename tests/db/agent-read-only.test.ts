import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { codeOf, play, runningOrg, type RunningOrg, runOnce, script } from "./agent-run-helpers";
import { clearAi, overrideEnv } from "./ai-helpers";
import { asPlatform } from "./billing-helpers";
import { call, cleanUp, connectOwner } from "./tenant-helpers";

/** Em somente leitura a organização lê e apaga o que é dela, e nada roda. */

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

describe("organização em somente leitura", () => {
  it("não testa nem vê a prévia; lê, para e apaga o conteúdo", async () => {
    script([{ text: "Oi." }]);
    const { runId } = await runOnce(org.boss, org.agentId);
    // O que a cobrança deixa quando a assinatura termina: sem a feature e em somente leitura.
    await asPlatform(owner, async (tx) => {
      await tx`update subscription set status = 'expired' where tenant_id = ${org.tenantId}`;
      await tx`update organization set access_mode = 'read_only' where id = ${org.tenantId}`;
    });
    const provider = script([{ text: "não" }]);
    const { cookie } = org.boss;

    expect(await codeOf(await play(org.boss, org.agentId))).toEqual([403, "TENANT_READ_ONLY"]);
    const preview = await call("POST", `/api/agents/${org.agentId}/playground/preview`, {
      cookie,
      body: { version: "active" },
    });
    expect(await codeOf(preview)).toEqual([403, "TENANT_READ_ONLY"]);
    expect(provider.calls).toHaveLength(0);

    expect((await call("GET", "/api/agents/runs", { cookie })).status).toBe(200);
    expect((await call("GET", `/api/agents/runs/${runId}`, { cookie })).status).toBe(200);
    expect((await call("POST", `/api/agents/runs/${runId}/stop`, { cookie })).status).toBe(200);
    expect((await call("DELETE", `/api/agents/runs/${runId}/content`, { cookie })).status).toBe(200);
  });
});
