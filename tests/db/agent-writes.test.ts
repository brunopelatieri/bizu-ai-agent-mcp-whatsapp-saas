import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { TOOLS } from "@/lib/tools/catalog";
import { createAgentOrg, createTestModel, enableBody, publishAgent } from "./agent-helpers";
import { detailOf, runOnce, script } from "./agent-run-helpers";
import { clearAi, overrideEnv } from "./ai-helpers";
import { asPlatform } from "./billing-helpers";
import { seedCloudChannel, tenantScope } from "./channels-helpers";
import { call, cleanUp, connectOwner, type TestUser } from "./tenant-helpers";
import { WRITE_ARGS, type WriteTarget, writeTarget } from "./tool-write-helpers";

/**
 * As escritas do catálogo no teste do agente. O teto está todo aberto e a pessoa é a proprietária: a única
 * coisa entre o modelo e o banco é a simulação.
 */

const WRITES = TOOLS.filter((tool) => tool.scope === "tenant" && tool.category !== "read");
const SETS = [...new Set(WRITES.map((tool) => tool.set))];

let owner: postgres.Sql;
let restoreEnv = () => {};
let boss: TestUser;
let tenantId: string;
let model: string;
let target: WriteTarget;

beforeAll(async () => {
  owner = connectOwner();
  restoreEnv = overrideEnv({ AI_OPENROUTER_API_KEY: "chave-de-teste", AI_RATE_PER_MIN: 1000 });
  model = await createTestModel();
  ({ boss, tenantId } = await createAgentOrg(owner, { limits: { agents: 10, agent_runs_month: 100 } }));
  const opened = await call("PUT", "/api/agents/settings", {
    cookie: boss.cookie,
    body: {
      toolSets: ["basico", ...SETS],
      personalDataEnabled: true,
      writeEnabled: true,
      deleteEnabled: true,
      identity: enableBody().identity,
    },
  });
  expect(opened.status, await opened.clone().text()).toBe(200);
  const scope = tenantScope(tenantId);
  target = await writeTarget(scope, tenantId, (await seedCloudChannel(scope)).id);
}, 60_000);

afterAll(async () => {
  restoreEnv();
  setAiProvidersForTests(undefined);
  await clearAi();
  await cleanUp(owner);
  await owner.end();
});

/** Tudo o que uma dessas escritas mudaria, linha a linha. */
async function snapshot() {
  const tables = [
    "customer",
    "customer_tag",
    "tag",
    "conversation",
    "chat_contact",
    "message",
    "audit_log",
    "tool_confirmation",
    "custom_field",
    "tool_approval",
  ];
  const rows: Record<string, string[]> = {};
  for (const table of tables) {
    const found = await asPlatform(
      owner,
      (tx) => tx<{ row: string }[]>`select to_jsonb(t)::text as row from ${tx(table)} t
        where tenant_id = ${tenantId} order by 1`,
    );
    rows[table] = found.map(({ row }) => row);
  }
  return rows;
}

describe("escritas do catálogo no teste do agente", () => {
  it("há escritas para provar, e todas têm argumentos de teste", () => {
    expect(WRITES.length).toBeGreaterThanOrEqual(14);
    expect(WRITES.map(({ name }) => name).sort()).toEqual(Object.keys(WRITE_ARGS).sort());
  });

  it.each(SETS)("%s: o modelo pede todas, cada uma é simulada e nenhuma linha muda", async (set) => {
    const names = WRITES.filter((tool) => tool.set === set).map(({ name }) => name);
    const agent = await publishAgent(boss, model, { name: `Escritas de ${set}`, toolSets: [set] });
    const provider = script([
      {
        tools: names.map((name) => ({ name, input: WRITE_ARGS[name]?.(target, boss.id) })),
      },
      { text: "Seria feito assim." },
    ]);
    const before = await snapshot();

    const { runId, status } = await runOnce(boss, agent.id);

    expect(status).toBe("succeeded");
    expect(provider.calls).toHaveLength(2);
    const { timeline } = await detailOf(boss, runId);
    const steps = timeline.filter(({ kind }) => kind === "tool");
    expect(steps.map(({ toolName, status, errorCode }) => [toolName, status, errorCode]).sort()).toEqual(
      names.map((name) => [name, "simulated", "simulado"]).sort(),
    );
    expect(await snapshot()).toEqual(before);
  });

  it("a mesma pessoa, pela tela, muda de verdade: o que segurou foi a simulação", async () => {
    const before = await snapshot();
    const claimed = await call("POST", `/api/inbox/conversations/${target.conversationId}/claim`, {
      cookie: boss.cookie,
    });

    expect(claimed.status, await claimed.clone().text()).toBe(200);
    expect((await snapshot()).conversation).not.toEqual(before.conversation);
  });
});
