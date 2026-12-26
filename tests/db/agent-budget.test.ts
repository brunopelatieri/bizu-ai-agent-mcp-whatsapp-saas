import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { providerError } from "@/lib/ai/testing";
import { resetBudgetCache } from "@/lib/ai/budget";
import {
  codeOf,
  eventsOf,
  personWith,
  play,
  runningOrg,
  type RunningOrg,
  runOnce,
  runsOf,
  script,
  usedRuns,
} from "./agent-run-helpers";
import { setPlan } from "./agent-helpers";
import { clearAi, overrideEnv } from "./ai-helpers";
import { asPlatform } from "./billing-helpers";
import { call, cleanUp, connectOwner, type TestUser } from "./tenant-helpers";

/** Sem saldo, o modelo não é chamado; com saldo, a conta fecha. */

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

let person: TestUser;

beforeEach(async () => {
  await asPlatform(owner, (tx) => tx`delete from agent_usage_month where tenant_id = ${org.tenantId}`);
  await asPlatform(owner, (tx) => tx`delete from agent_run where tenant_id = ${org.tenantId}`);
  await asPlatform(owner, (tx) => tx`delete from ai_usage where tenant_id = ${org.tenantId}`);
  await setMonthly(null);
  resetBudgetCache();
  person = await personWith(owner, org.boss, org.tenantId, ["agent:read", "agent:manage", "customer:read"]);
});

const limit = (runs: number) =>
  setPlan(owner, org.tenantId, { limits: { agents: 10, agent_runs_month: runs }, features: ["agents"] });
const setMonthly = (value: number | null) =>
  asPlatform(
    owner,
    (tx) => tx`update agent_tenant_setting set monthly_budget_micro_usd = ${value} where tenant_id = ${org.tenantId}`,
  );
const search = { tools: [{ name: "buscar_clientes", input: { busca: "Ana" } }] };

describe("cota do mês", () => {
  it("corrida na última vaga: uma passa, a outra é recusada sem chamar o modelo", async () => {
    await limit(1);
    const provider = script([{ text: "a" }, { text: "b" }]);
    const other = await personWith(owner, org.boss, org.tenantId, ["agent:read", "agent:manage"]);
    const responses = await Promise.all([play(person, org.agentId), play(other, org.agentId)]);

    expect(responses.map(({ status }) => status).sort()).toEqual([200, 403]);
    for (const response of responses) await response.text();
    expect(provider.calls).toHaveLength(1);
    expect(await usedRuns(owner, org.tenantId)).toBe(1);
    // A recusada não deixa registro.
    expect(await runsOf(owner, org.tenantId)).toHaveLength(1);
    await limit(100);
  });

  it("limite ausente no plano é zero", async () => {
    await setPlan(owner, org.tenantId, { limits: { agents: 10 }, features: ["agents"] });
    expect(await codeOf(await play(person, org.agentId))).toEqual([403, "PLAN_LIMIT_REACHED"]);
    await limit(100);
  });

  it("provedor fora antes do primeiro pedaço devolve a vaga; depois, não", async () => {
    const down = { throws: providerError(503) };
    script([down, down]);
    expect(await codeOf(await play(person, org.agentId))).toEqual([502, "AI_PROVIDER_UNAVAILABLE"]);
    expect(await usedRuns(owner, org.tenantId)).toBe(0);
    expect(await runsOf(owner, org.tenantId)).toMatchObject([
      { status: "failed", outcome_code: "AI_PROVIDER_UNAVAILABLE" },
    ]);

    script([{ text: "Começo", errorAfter: providerError(500) }]);
    expect((await runOnce(person, org.agentId)).status).toBe("failed");
    expect(await usedRuns(owner, org.tenantId)).toBe(1);
  });
});

describe("dinheiro", () => {
  it("teto do dia esgotado recusa antes do registro e do modelo", async () => {
    const provider = script([{ text: "não" }]);
    const restore = overrideEnv({ AI_DAILY_BUDGET_USD: 0 });
    resetBudgetCache();
    try {
      expect(await codeOf(await play(person, org.agentId))).toEqual([expect.any(Number), "AI_BUDGET_REACHED"]);
    } finally {
      restore();
      resetBudgetCache();
    }
    expect(provider.calls).toHaveLength(0);
    expect(await runsOf(owner, org.tenantId)).toHaveLength(0);
    expect(await usedRuns(owner, org.tenantId)).toBe(0);
  });

  it("teto do mês da organização soma só os agentes, e zero recusa tudo", async () => {
    await setMonthly(0);
    expect(await codeOf(await play(person, org.agentId))).toEqual([429, "AGENT_MONTHLY_BUDGET_REACHED"]);

    await setMonthly(10);
    script([{ text: "Oi." }, { text: "não" }]);
    expect((await runOnce(person, org.agentId)).costMicroUsd).toBeGreaterThan(10);
    expect(await codeOf(await play(person, org.agentId))).toEqual([429, "AGENT_MONTHLY_BUDGET_REACHED"]);

    // O gasto do assistente de chat não entra nesta conta.
    await asPlatform(owner, (tx) => tx`update ai_usage set purpose = 'chat' where tenant_id = ${org.tenantId}`);
    script([{ text: "Oi." }]);
    expect((await runOnce(person, org.agentId)).status).toBe("succeeded");
  });

  it("teto da execução para entre os passos, com a conta certa no uso e no registro", async () => {
    const provider = script([{ ...search, usage: { input: 10_000, output: 10 } }, { text: "não" }]);
    const restore = overrideEnv({ AGENT_RUN_BUDGET_USD: 0.0005 });
    const run = await runOnce(person, org.agentId).finally(restore);

    expect(run).toMatchObject({ status: "budget", outcomeCode: "AGENT_BUDGET_REACHED", steps: 1 });
    expect(provider.calls).toHaveLength(1);
    const rows = await asPlatform(
      owner,
      (tx) => tx`select u.purpose, u.run_id, u.cost_micro_usd = r.cost_micro_usd as same
        from ai_usage u join agent_run r on r.id = u.run_id where u.tenant_id = ${org.tenantId}`,
    );
    expect(rows).toMatchObject([{ purpose: "playground", run_id: run.runId, same: true }]);
  });
});

describe("ao mesmo tempo e parada", () => {
  it("a terceira execução da mesma pessoa é recusada; parar libera, mesmo pedindo por outra rota", async () => {
    script([{ text: "um", hang: true }, { text: "dois", hang: true }]);
    const running = await Promise.all([play(person, org.agentId), play(person, org.agentId)]);
    expect(await codeOf(await play(person, org.agentId))).toEqual([409, "AGENT_BUSY"]);

    for (const { id } of await runsOf(owner, org.tenantId)) {
      const stop = await call("POST", `/api/agents/runs/${id}/stop`, { cookie: person.cookie });
      expect(await stop.json()).toEqual({ stopping: true });
    }
    for (const response of running) {
      expect((await eventsOf(response)).at(-1)).toMatchObject({
        type: "end",
        run: { status: "cancelled", outcomeCode: "AGENT_STOPPED" },
      });
    }
    script([{ text: "Oi." }]);
    const { runId, status } = await runOnce(person, org.agentId);
    expect(status).toBe("succeeded");
    const late = await call("POST", `/api/agents/runs/${runId}/stop`, { cookie: person.cookie });
    expect(await late.json()).toEqual({ stopping: false });
  });

  it("parada pedida em outro processo é vista pelo banco", async () => {
    script([{ text: "Começo", hang: true }]);
    const events = await eventsOf(await play(person, org.agentId), async (event) => {
      if (event.type === "text") {
        await asPlatform(
          owner,
          (tx) => tx`update agent_run set cancel_requested_at = now() where tenant_id = ${org.tenantId}`,
        );
      }
    });
    expect(events.at(-1)).toMatchObject({ run: { status: "cancelled" } });
  });

  it("dez testes por minuto e por pessoa", async () => {
    script(Array.from({ length: 10 }, () => ({ text: "Oi." })));
    for (let index = 0; index < 10; index += 1) await runOnce(person, org.agentId);
    expect(await codeOf(await play(person, org.agentId))).toEqual([429, "RATE_LIMITED"]);
  });
});
