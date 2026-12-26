import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { type FakeTurn, fakeProvider } from "@/lib/ai/testing";
import type { AgentRunDetail, AgentRunEvent } from "@/lib/schemas/agent-runs";
import {
  addPerson,
  createAgentOrg,
  createTestModel,
  jsonAs,
  publishAgent,
} from "./agent-helpers";
import { clearAi, overrideEnv } from "./ai-helpers";
import { asPlatform, bodyOf } from "./billing-helpers";
import { call, cleanUp, connectOwner, type TestUser } from "./tenant-helpers";

/** O playground de ponta a ponta: rota, laço, registro e quem lê o quê. */

let owner: postgres.Sql;
let restoreEnv = () => {};
let boss: TestUser;
let tenantId: string;
let agentId: string;

beforeAll(async () => {
  owner = connectOwner();
  restoreEnv = overrideEnv({ AI_OPENROUTER_API_KEY: "chave-de-teste", AI_RATE_PER_MIN: 1000 });
});

beforeEach(async () => {
  const model = await createTestModel();
  ({ boss, tenantId } = await createAgentOrg(owner, { limits: { agents: 10, agent_runs_month: 3 } }));
  agentId = (await publishAgent(boss, model, { toolSets: ["basico"] })).id;
});

afterAll(async () => {
  restoreEnv();
  setAiProvidersForTests(undefined);
  await clearAi();
  await cleanUp(owner);
  await owner.end();
});

function script(turns: FakeTurn[]) {
  const provider = fakeProvider(turns, { id: "alfa" });
  setAiProvidersForTests([provider]);
  return provider;
}

const play = (user: TestUser, body: object = {}) =>
  call("POST", `/api/agents/${agentId}/playground`, {
    cookie: user.cookie,
    body: { version: "active", input: "Quais etiquetas existem?", ...body },
  });

async function eventsOf(response: Response) {
  expect(response.status, await response.clone().text()).toBe(200);
  const text = await response.text();
  return text.trim().split("\n").map((line) => JSON.parse(line) as AgentRunEvent);
}

const endOf = (events: AgentRunEvent[]) => {
  const last = events.at(-1);
  if (last?.type !== "end") throw new Error("o stream acabou sem o fim");
  return last.run;
};

const usedRuns = async () => {
  const [row] = await asPlatform(
    owner,
    (tx) => tx<{ runs: number }[]>`select runs from agent_usage_month where tenant_id = ${tenantId}`,
  );
  return row?.runs ?? 0;
};

describe("playground", () => {
  it("responde em stream, consulta de verdade e grava a linha do tempo", async () => {
    const provider = script([
      { tools: [{ name: "listar_etiquetas" }] },
      { text: "Nenhuma etiqueta." },
    ]);
    const run = endOf(await eventsOf(await play(boss)));

    expect(run).toMatchObject({ status: "succeeded", outcomeCode: null, steps: 2, toolCalls: 1 });
    expect(provider.calls).toHaveLength(2);
    expect(await usedRuns()).toBe(1);

    const response = await call("GET", `/api/agents/runs/${run.runId}`, { cookie: boss.cookie });
    const detail = (await jsonAs<{ run: AgentRunDetail }>(response)).run;
    expect(detail).toMatchObject({
      dryRun: true,
      mode: "playground",
      input: "Quais etiquetas existem?",
      output: "Nenhuma etiqueta.",
      contentHidden: false,
    });
    expect(detail.timeline.map(({ kind, status }) => [kind, status])).toEqual([
      ["model", "ok"],
      ["tool", "ok"],
      ["model", "ok"],
    ]);
  });

  it("sem execuções no plano recusa antes de chamar o modelo", async () => {
    const provider = script([{ text: "1" }, { text: "2" }, { text: "3" }, { text: "4" }]);
    for (let index = 0; index < 3; index += 1) await eventsOf(await play(boss));
    const refused = await play(boss);

    expect([refused.status, (await bodyOf(refused)).code]).toEqual([403, "PLAN_LIMIT_REACHED"]);
    expect(provider.calls).toHaveLength(3);
  });

  it("modo real é recusado, e membro sem gestão não testa nem vê a execução alheia", async () => {
    script([{ text: "Oi." }]);
    const real = await play(boss, { real: true });
    expect([real.status, (await bodyOf(real)).code]).toEqual([400, "AGENT_REAL_NOT_AVAILABLE"]);

    const { runId } = endOf(await eventsOf(await play(boss)));
    const member = await addPerson(owner, tenantId, "member");
    expect((await play(member)).status).toBe(403);
    const seen = await call("GET", `/api/agents/runs/${runId}`, { cookie: member.cookie });
    expect(seen.status).toBe(404);
  });
});
