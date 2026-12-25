import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resetEnvForTests } from "@/lib/env";
import { executeDeletion } from "@/lib/lgpd/deletion";
import { buildExportFiles } from "@/lib/lgpd/export";
import { addPerson, createAgentOrg, createTestModel, publishAgent } from "./agent-helpers";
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
    const before = process.env.AGENTS_ENABLED;
    process.env.AGENTS_ENABLED = "false";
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
      process.env.AGENTS_ENABLED = before;
      resetEnvForTests();
    }
  });
});
