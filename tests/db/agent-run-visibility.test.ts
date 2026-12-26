import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import type { AgentRunPage } from "@/lib/schemas/agent-runs";
import { jsonAs } from "./agent-helpers";
import {
  codeOf,
  detailOf,
  personWith,
  runningOrg,
  type RunningOrg,
  runOnce,
  script,
} from "./agent-run-helpers";
import { clearAi, overrideEnv } from "./ai-helpers";
import { asPlatform } from "./billing-helpers";
import { call, cleanUp, connectOwner, type TestUser } from "./tenant-helpers";

/** Quem lê o conteúdo de uma execução: a pessoa dela e o proprietário. Administrar agentes não basta (A41). */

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

const listed = async (user: TestUser, query = "") =>
  jsonAs<AgentRunPage>(await call("GET", `/api/agents/runs${query}`, { cookie: user.cookie }));
const search = { tools: [{ name: "buscar_clientes", input: { busca: "Ana" } }] };

describe("conteúdo das execuções", () => {
  it("o gerente vê o registro dos outros sem o conteúdo; a pessoa e o dono, com ele", async () => {
    const runner = await personWith(owner, org.boss, org.tenantId, ["agent:read", "agent:manage", "customer:read"]);
    const manager = await personWith(owner, org.boss, org.tenantId, ["agent:read", "agent:manage"]);
    const reader = await personWith(owner, org.boss, org.tenantId, ["agent:read"]);
    script([search, { text: "Ana Souza existe." }]);
    const { runId } = await runOnce(runner, org.agentId);

    for (const person of [runner, org.boss]) {
      const run = await detailOf(person, runId);
      expect(run).toMatchObject({ contentHidden: false, output: "Ana Souza existe.", canErase: true });
      expect(JSON.stringify(run.timeline)).toContain("Ana Souza");
      expect(run.timeline.map(({ toolTitle }) => toolTitle)).toContain("Buscar clientes");
    }

    const hidden = await detailOf(manager, runId);
    expect(hidden).toMatchObject({ contentHidden: true, input: null, output: null, canErase: false });
    expect(hidden.timeline.map(({ content, toolName }) => [content, toolName])).toEqual([
      [null, null],
      [null, "buscar_clientes"],
      [null, null],
    ]);
    expect(JSON.stringify(hidden)).not.toMatch(/Ana|Quais clientes/);
    expect((await call("GET", `/api/agents/runs/${runId}`, { cookie: reader.cookie })).status).toBe(404);

    // A lista não traz conteúdo para ninguém, e quem só lê vê só as próprias.
    expect(JSON.stringify(await listed(org.boss))).not.toMatch(/Ana Souza|Quais clientes/);
    expect((await listed(manager)).runs.map(({ id }) => id)).toContain(runId);
    expect((await listed(manager, "?mine=true")).runs).toEqual([]);
    expect((await listed(reader)).runs).toEqual([]);

    const erase = await call("DELETE", `/api/agents/runs/${runId}/content`, { cookie: manager.cookie });
    expect(await codeOf(erase)).toEqual([403, "PERMISSION_DENIED"]);
    const own = await call("DELETE", `/api/agents/runs/${runId}/content`, { cookie: runner.cookie });
    expect(own.status).toBe(200);
    expect(await detailOf(org.boss, runId)).toMatchObject({
      input: null,
      output: null,
      contentHidden: false,
      canErase: false,
      contentPrunedAt: expect.any(String),
      steps: 2,
    });
  });

  it("documento e cartão não chegam ao registro", async () => {
    script([{ text: "O CPF é 529.982.247-25." }]);
    const { runId } = await runOnce(org.boss, org.agentId, { input: "Meu CPF: 529.982.247-25" });

    expect(JSON.stringify(await detailOf(org.boss, runId))).not.toContain("529.982");
  });

  it("a lista pagina sem repetir nem pular, e filtra", async () => {
    await asPlatform(
      owner,
      (tx) => tx`insert into agent_run (tenant_id, agent_id, agent_name, definition_hash, root_run_id, id, mode,
          dry_run, attended, audience, user_id, model_ref, status, created_at)
        select ${org.tenantId}, ${org.agentId}, 'Agente', ${"0".repeat(64)}, gen_random_uuid(), gen_random_uuid(),
          'playground', true, true, 'internal', ${org.boss.id}, 'alfa:x', 'timeout',
          now() - interval '1 day' - (n / 3) * interval '1 second'
        from generate_series(1, 65) n`,
    );
    const seen: string[] = [];
    let cursor: string | null = "";
    while (cursor !== null) {
      const page: AgentRunPage = await listed(
        org.boss,
        `?status=timeout${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`,
      );
      seen.push(...page.runs.map(({ id }) => id));
      cursor = page.nextCursor;
    }

    expect(seen).toHaveLength(65);
    expect(new Set(seen).size).toBe(65);
    expect((await listed(org.boss, "?mode=eval")).runs).toEqual([]);
    expect((await call("GET", "/api/agents/runs?cursor=x", { cookie: org.boss.cookie })).status).toBe(400);
  });
});
