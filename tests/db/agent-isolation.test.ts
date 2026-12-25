import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { withTenant } from "@/db/rls";
import { agent, agentTenantSetting, agentVersion } from "@/db/schema";
import type { AgentOptions } from "@/lib/schemas/agent";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import {
  createAgent,
  createAgentOrg,
  createTestModel,
  jsonAs,
  publish,
  publishAgent,
  readAgent,
  saveDraft,
} from "./agent-helpers";
import { clearAi, currentDefaultModel, overrideEnv, removeTenants } from "./ai-helpers";
import { bodyOf } from "./billing-helpers";
import { call, connectOwner, type TestUser } from "./tenant-helpers";

/** Uma organização nunca alcança o agente de outra: nem pela API, nem pelo banco. */

describe("isolamento dos agentes entre organizações", () => {
  let owner: postgres.Sql;
  let previousDefault: string | null;
  let model: string;
  let mine: { boss: TestUser; tenantId: string };
  let other: { boss: TestUser; tenantId: string };
  let target: { id: string; version: { id: string } };
  let restoreEnv: () => void;

  beforeAll(async () => {
    owner = connectOwner();
    previousDefault = await currentDefaultModel();
    restoreEnv = overrideEnv({ AI_OPENROUTER_API_KEY: "sk-teste" });
    model = await createTestModel();
    mine = await createAgentOrg(owner);
    other = await createAgentOrg(owner);
    target = await publishAgent(mine.boss, model, { name: "Segredo" });
  });

  afterAll(async () => {
    setAiProvidersForTests(undefined);
    restoreEnv();
    await clearAi(previousDefault);
    await removeTenants(owner, [mine.tenantId, other.tenantId]);
    await owner.end();
  });

  it("toda rota com o id de outra organização responde 404", async () => {
    const id = target.id;
    const version = target.version.id;
    const { draft } = await readAgent(mine.boss, id);
    const routes: Array<[string, string, unknown?]> = [
      ["GET", `/${id}`],
      ["PATCH", `/${id}`, { name: "Tomado" }],
      ["PUT", `/${id}/draft`, { definition: draft?.definition, draftUpdatedAt: draft?.updatedAt }],
      ["GET", `/${id}/publish/preview`],
      ["POST", `/${id}/publish`, { definitionHash: "0".repeat(64) }],
      ["GET", `/${id}/versions`],
      ["GET", `/${id}/versions/${version}`],
      ["POST", `/${id}/versions/${version}/restore`],
      ["POST", `/${id}/duplicate`],
      ["POST", `/${id}/archive`],
      ["POST", `/${id}/restore`],
      ["DELETE", `/${id}`],
      ["GET", `/${id}/reach`],
      ["GET", `/${id}/reach?versionId=${version}`],
    ];

    for (const [method, path, body] of routes) {
      const response = await call(method, `/api/agents${path}`, {
        cookie: other.boss.cookie,
        body,
      });
      expect([method, path, response.status]).toEqual([method, path, 404]);
    }

    expect(await readAgent(mine.boss, id)).toMatchObject({ name: "Segredo", status: "published" });
  });

  it("a versão de outro agente não é lida pelo meu id", async () => {
    const own = await createAgent(other.boss);

    const response = await call(
      "GET",
      `/api/agents/${own}/versions/${target.version.id}`,
      { cookie: other.boss.cookie },
    );

    expect(response.status).toBe(404);
  });

  it("a lista e as opções não trazem agentes de fora, e o de fora não vira sub-agente", async () => {
    const list = await bodyOf(
      await call("GET", "/api/agents", { cookie: other.boss.cookie }),
    );
    const options = await jsonAs<AgentOptions>(
      await call("GET", "/api/agents/options", { cookie: other.boss.cookie }),
    );
    expect(JSON.stringify(list)).not.toContain(target.id);
    expect(options.subagents).toEqual([]);

    const own = await createAgent(other.boss);
    await saveDraft(other.boss, own, {
      instructions: "Oi",
      model,
      subagents: [{ agentId: target.id, alias: "alheio", description: "De outra organização" }],
    });
    const response = await publish(other.boss, own);
    const body = await bodyOf(response);

    expect(response.status).toBe(400);
    expect(body.issues).toContainEqual(
      expect.objectContaining({ code: "AGENT_SUBAGENT_UNAVAILABLE" }),
    );
    expect(JSON.stringify(body)).not.toContain("Segredo");
  });

  it("no banco, o RLS esconde as linhas e a chave composta recusa versão cruzada", async () => {
    const seen = await withTenant(other.tenantId, async (tx) => ({
      agents: await tx.select().from(agent).where(eq(agent.id, target.id)),
      versions: await tx.select().from(agentVersion).where(eq(agentVersion.agentId, target.id)),
      settings: await tx
        .select()
        .from(agentTenantSetting)
        .where(eq(agentTenantSetting.tenantId, mine.tenantId)),
    }));
    expect(seen).toEqual({ agents: [], versions: [], settings: [] });

    await expect(
      withTenant(other.tenantId, (tx) =>
        tx.insert(agentVersion).values({
          agentId: target.id,
          tenantId: other.tenantId,
          number: 99,
          definition: {},
          definitionHash: "x",
        }),
      ),
    ).rejects.toThrow();
  });
});
