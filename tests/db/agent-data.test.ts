import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvForTests } from "@/lib/env";
import { executeDeletion } from "@/lib/lgpd/deletion";
import { buildExportFiles } from "@/lib/lgpd/export";
import { sweepAgentRuns } from "@/lib/agents/sweep";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { pruneAgentRuns } from "@/lib/lgpd/agent-data";
import { addPerson, createAgentOrg, createTestModel, publishAgent } from "./agent-helpers";
import { runningOrg, type RunningOrg, runOnce, runsOf, script } from "./agent-run-helpers";
import { overrideEnv } from "./ai-helpers";
import { asPlatform } from "./billing-helpers";
import { PASSWORD } from "./security-helpers";
import { call, cleanUp, connectOwner, type TestUser } from "./tenant-helpers";

/**
 * Ciclo de vida dos dados dos agentes (spec-seguranca, "LGPD"): a exportação leva, a exclusão
 * apaga ou solta o nome. O código é do núcleo e não depende do módulo ligado.
 */

let owner: postgres.Sql;

beforeAll(() => {
  owner = connectOwner();
});

afterAll(async () => {
  await cleanUp(owner);
  await owner.end();
});

async function makeDueAndRun(subjectId: string) {
  const [request] = await asPlatform(
    owner,
    (tx) => tx<{ id: string }[]>`
      update deletion_request set scheduled_for = now() - interval '1 day'
      where subject_id = ${subjectId} and status = 'pending' returning id
    `,
  );

  return executeDeletion(request?.id ?? "");
}

const countOf = async (table: string, tenantId: string) => {
  const [row] = await asPlatform(
    owner,
    (tx) => tx<{ total: number }[]>`
      select count(*)::int as total from ${tx(table)} where tenant_id = ${tenantId}
    `,
  );

  return row?.total ?? 0;
};

async function exportedAgents(person: TestUser) {
  const files = await buildExportFiles({ type: "user", id: person.id });
  const file = files.find(({ name }) => name.startsWith("agentes-"));

  return file ? JSON.parse(file.data.toString("utf8")) : null;
}

describe("LGPD dos agentes", () => {
  it("a exportação do proprietário leva agentes, versões e configuração", async () => {
    const model = await createTestModel();
    const { boss } = await createAgentOrg(owner);
    await publishAgent(boss, model, { instructions: "Atenda com calma." });

    const data = await exportedAgents(boss);

    expect(data.configuracao).toMatchObject({ enabled: true });
    expect(data.agentes).toHaveLength(1);
    expect(data.agentes[0].rascunho.instructions).toBe("Atenda com calma.");
    expect(data.agentes[0].versoes).toHaveLength(1);
    expect(data.agentes[0].versoes[0].definition.instructions).toBe("Atenda com calma.");
  });

  it("quem não é proprietário não leva os agentes da organização", async () => {
    const { tenantId } = await createAgentOrg(owner);
    const admin = await addPerson(owner, tenantId, "admin");

    expect(await exportedAgents(admin)).toBeNull();
  });

  it("excluir a conta solta o nome de quem criou, editou e publicou", async () => {
    const model = await createTestModel();
    const { tenantId } = await createAgentOrg(owner);
    const admin = await addPerson(owner, tenantId, "admin");
    const { id: agentId } = await publishAgent(admin, model);

    const removed = await call("DELETE", "/api/me", {
      cookie: admin.cookie,
      body: { password: PASSWORD },
    });
    expect(removed.status).toBeLessThan(300);
    expect(await makeDueAndRun(admin.id)).toBe("executed");

    const [agent] = await asPlatform(
      owner,
      (tx) => tx<{ created_by: string | null; draft_updated_by: string | null }[]>`
        select created_by, draft_updated_by from agent where id = ${agentId}
      `,
    );
    expect(agent).toEqual({ created_by: null, draft_updated_by: null });

    const versions = await asPlatform(
      owner,
      (tx) => tx<{ published_by: string | null }[]>`
        select published_by from agent_version where agent_id = ${agentId}
      `,
    );
    expect(versions).toEqual([{ published_by: null }]);
  });

  it("excluir a organização apaga as tabelas dos agentes", async () => {
    const model = await createTestModel();
    const { boss, tenantId } = await createAgentOrg(owner);
    await publishAgent(boss, model);
    await asPlatform(
      owner,
      (tx) => tx`
        insert into agent_usage_month (tenant_id, period, runs) values (${tenantId}, '2026-12', 3)
      `,
    );

    const removed = await call("DELETE", "/api/tenant", {
      cookie: boss.cookie,
      body: { password: PASSWORD },
    });
    expect(removed.status).toBeLessThan(300);
    expect(await makeDueAndRun(tenantId)).toBe("executed");

    for (const table of ["agent", "agent_version", "agent_tenant_setting", "agent_usage_month"]) {
      expect(await countOf(table, tenantId), table).toBe(0);
    }
  });

  it("com o módulo desligado, as rotas somem e exportação e exclusão continuam", async () => {
    const model = await createTestModel();
    const { boss, tenantId } = await createAgentOrg(owner);
    await publishAgent(boss, model);
    const before = { ...process.env };
    process.env.AGENTS_ENABLED = "false";
    process.env.AGENT_TUNING_ENABLED = "false";
    resetEnvForTests();

    try {
      expect((await call("GET", "/api/agents", { cookie: boss.cookie })).status).toBe(404);
      expect((await exportedAgents(boss))?.agentes).toHaveLength(1);

      const removed = await call("DELETE", "/api/tenant", {
        cookie: boss.cookie,
        body: { password: PASSWORD },
      });
      expect(removed.status).toBeLessThan(300);
      expect(await makeDueAndRun(tenantId)).toBe("executed");
      expect(await countOf("agent", tenantId)).toBe(0);
    } finally {
      process.env.AGENTS_ENABLED = before.AGENTS_ENABLED;
      process.env.AGENT_TUNING_ENABLED = before.AGENT_TUNING_ENABLED;
      resetEnvForTests();
    }
  });
});

describe("LGPD das execuções", () => {
  let org: RunningOrg;
  let restoreEnv = () => {};

  beforeAll(async () => {
    restoreEnv = overrideEnv({ AI_OPENROUTER_API_KEY: "chave-de-teste" });
    org = await runningOrg(owner);
  });

  afterAll(() => {
    restoreEnv();
    setAiProvidersForTests(undefined);
  });

  const run = async (person: TestUser, at = org) => {
    script([
      { tools: [{ name: "buscar_clientes", input: { busca: "Ana" } }] },
      { text: "Ana Souza existe." },
    ]);
    return (await runOnce(person, at.agentId)).runId;
  };
  const rowOf = async (id: string) => {
    const [row] = await asPlatform(
      owner,
      (tx) => tx<
        { user_id: string | null; input: string | null; output: string | null; pruned: boolean; kept: number; steps: number }[]
      >`
        select user_id, input, output, content_pruned_at is not null as pruned, steps,
          (select count(*)::int from agent_run_step s where s.run_id = r.id and s.content is not null) as kept
        from agent_run r where id = ${id}`,
    );
    return row;
  };
  const change = (id: string, values: Record<string, unknown>) =>
    asPlatform(owner, (tx) => tx`update agent_run set ${tx(values)} where id = ${id}`);
  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);
  const erased = { input: null, output: null, pruned: true, kept: 0, steps: 2 };

  it("a exportação leva as execuções da pessoa, com o conteúdo, e só as dela", async () => {
    const admin = await addPerson(owner, org.tenantId, "admin");
    await run(admin);
    const read = async (person: TestUser) => {
      const files = await buildExportFiles({ type: "user", id: person.id });
      const file = files.find(({ name }) => name === "execucoes-de-agentes.json");
      return JSON.parse(file?.data.toString("utf8") ?? "null");
    };

    const own = await read(admin);
    expect(own.execucoes).toHaveLength(1);
    expect(own.execucoes[0]).toMatchObject({ entrada: "Quais clientes existem?", resposta: "Ana Souza existe." });
    expect(own.execucoes[0].passos).toHaveLength(3);
    expect((await read(org.boss)).execucoes).toEqual([]);
  });

  it("excluir a conta apaga o conteúdo e solta o nome; a contagem fica", async () => {
    const admin = await addPerson(owner, org.tenantId, "admin");
    const id = await run(admin);
    expect(await rowOf(id)).toMatchObject({ user_id: admin.id, pruned: false, kept: 3 });

    const removed = await call("DELETE", "/api/me", { cookie: admin.cookie, body: { password: PASSWORD } });
    expect(removed.status).toBeLessThan(300);
    expect(await makeDueAndRun(admin.id)).toBe("executed");
    expect(await rowOf(id)).toEqual({ ...erased, user_id: null });
  });

  it("sair da equipe apaga o conteúdo", async () => {
    const admin = await addPerson(owner, org.tenantId, "admin");
    const id = await run(admin);
    const [membership] = await owner<{ id: string }[]>`select id from member where user_id = ${admin.id}`;
    const removed = await call("DELETE", `/api/team/members/${membership?.id}`, { cookie: org.boss.cookie });

    expect(removed.status).toBe(200);
    expect(await rowOf(id)).toMatchObject(erased);
  });

  it("excluir o cliente apaga o conteúdo das execuções ligadas a ele, com as filhas", async () => {
    const [linked, child, other] = [await run(org.boss), await run(org.boss), await run(org.boss)];
    await change(linked, { subject_type: "customer", subject_id: org.customerId });
    await change(child, { root_run_id: linked, depth: 1 });

    const removed = await call("DELETE", `/api/customers/${org.customerId}`, { cookie: org.boss.cookie });
    expect(removed.status).toBe(200);
    expect(await rowOf(linked)).toMatchObject(erased);
    expect(await rowOf(child)).toMatchObject(erased);
    expect(await rowOf(other)).toMatchObject({ pruned: false });
  });

  it("a poda apaga o conteúdo em 30 dias e a linha em 90, com os módulos desligados", async () => {
    const [recent, month, quarter] = [await run(org.boss), await run(org.boss), await run(org.boss)];
    await change(month, { created_at: daysAgo(31) });
    await change(quarter, { created_at: daysAgo(91) });
    const restore = overrideEnv({
      AGENTS_ENABLED: false,
      KNOWLEDGE_ENABLED: false,
      AI_CHAT_ENABLED: false,
      AGENT_RUN_RETENTION_DAYS: 90,
      AGENT_RUN_CONTENT_RETENTION_DAYS: 30,
    });
    await pruneAgentRuns().finally(restore);

    expect(await rowOf(recent)).toMatchObject({ pruned: false });
    expect(await rowOf(month)).toMatchObject(erased);
    expect(await rowOf(quarter)).toBeUndefined();
  });

  it("a varredura fecha a execução órfã e não toca na que está no prazo", async () => {
    const [orphan, alive] = [await run(org.boss), await run(org.boss)];
    await change(orphan, { status: "running", finished_at: null, started_at: daysAgo(1) });
    await change(alive, { status: "running", finished_at: null, started_at: new Date() });
    expect((await sweepAgentRuns()).closed).toBeGreaterThanOrEqual(1);

    const rows = new Map((await runsOf(owner, org.tenantId)).map((row) => [row.id, row]));
    expect(rows.get(orphan)).toMatchObject({ status: "interrupted", outcome_code: "AGENT_INTERRUPTED" });
    expect(rows.get(alive)).toMatchObject({ status: "running" });
    await change(alive, { status: "succeeded" });
  });

  it("excluir a organização apaga execuções e passos", async () => {
    const leaving = await runningOrg(owner);
    await run(leaving.boss, leaving);
    const removed = await call("DELETE", "/api/tenant", {
      cookie: leaving.boss.cookie,
      body: { password: PASSWORD },
    });
    expect(removed.status).toBeLessThan(300);
    expect(await makeDueAndRun(leaving.tenantId)).toBe("executed");

    for (const table of ["agent_run", "agent_run_step"]) {
      expect(await countOf(table, leaving.tenantId), table).toBe(0);
    }
  });
});
