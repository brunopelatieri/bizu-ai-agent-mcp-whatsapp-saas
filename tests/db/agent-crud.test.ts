import type postgres from "postgres";
import type {
  AgentListItem,
  AgentSettingsView,
  AgentVersionSummary,
} from "@/lib/schemas/agent";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import {
  addPerson,
  createAgent,
  createAgentOrg,
  createTestModel,
  enableBody,
  jsonAs,
  previewOf,
  publish,
  publishAgent,
  readAgent,
  saveDraft,
} from "./agent-helpers";
import { clearAi, currentDefaultModel, overrideEnv, removeTenants } from "./ai-helpers";
import { bodyOf } from "./billing-helpers";
import { PASSWORD } from "./security-helpers";
import { call, connectOwner, type TestUser } from "./tenant-helpers";

/** `/api/agents/*`: configuração, rascunho, publicação, versões, arquivar, excluir e auditoria. */

describe("cadastro de agentes", () => {
  let owner: postgres.Sql;
  let previousDefault: string | null;
  let model: string;
  let boss: TestUser;
  let admin: TestUser;
  let member: TestUser;
  let tenantId: string;
  const tenants: string[] = [];
  const restores: Array<() => void> = [];

  const send = (user: TestUser, method: string, path: string, body?: unknown) =>
    call(method, `/api/agents${path}`, { cookie: user.cookie, body });

  async function org(options?: Parameters<typeof createAgentOrg>[1]) {
    const created = await createAgentOrg(owner, options);
    tenants.push(created.tenantId);
    return created;
  }

  const auditOf = async (targetId: string) => {
    const rows = await owner.begin(async (tx) => {
      await tx`select set_config('app.bypass_tenant', 'on', true)`;
      return tx<{ action: string; metadata: Record<string, unknown> | null }[]>`
        select action, metadata from audit_log where target_id = ${targetId} order by created_at
      `;
    });
    return rows.map(({ action }) => action);
  };

  beforeAll(async () => {
    owner = connectOwner();
    previousDefault = await currentDefaultModel();
    restores.push(overrideEnv({ AI_OPENROUTER_API_KEY: "sk-teste" }));
    model = await createTestModel();
    ({ boss, tenantId } = await org({ limits: { agents: 20 } }));
    admin = await addPerson(owner, tenantId, "admin");
    member = await addPerson(owner, tenantId, "member");
  });

  afterAll(async () => {
    setAiProvidersForTests(undefined);
    for (const restore of restores) restore();
    await clearAi(previousDefault);
    await removeTenants(owner, tenants);
    await owner.end();
  });

  describe("configuração", () => {
    it("ligar pede o termo vigente e a senha, e só então vale", async () => {
      const created = await org({ enabled: false });
      const put = (body: unknown) => send(created.boss, "PUT", "/settings", body);

      const closed = await send(created.boss, "GET", "");
      expect(await bodyOf(closed)).toMatchObject({ code: "AGENTS_DISABLED" });

      const noTerms = await put({ enabled: true, identity: { password: PASSWORD } });
      expect(await bodyOf(noTerms)).toMatchObject({ code: "AGENT_TERMS_REQUIRED" });

      const stale = await put({ ...enableBody(), acceptTermsVersion: "2000-01" });
      expect(await bodyOf(stale)).toMatchObject({ code: "STALE_LEGAL_VERSION" });

      const { identity: _identity, ...noPassword } = enableBody();
      expect(await bodyOf(await put(noPassword))).toMatchObject({ code: "IDENTITY_REQUIRED" });

      const wrong = await put({ ...enableBody(), identity: { password: "Senha-errada-123" } });
      expect(wrong.status).toBe(403);
      expect(await bodyOf(wrong)).toMatchObject({ code: "INVALID_CREDENTIALS" });

      const view = await jsonAs<AgentSettingsView>(await send(created.boss, "GET", "/settings"));
      expect(view.settings).toMatchObject({ enabled: false, toolSets: ["basico"], terms: null });
    });

    it("desligar e apertar não pedem senha; religar pede, mas não o termo de novo", async () => {
      const created = await org();
      const put = (body: unknown) => send(created.boss, "PUT", "/settings", body);

      const off = await send(created.boss, "POST", "/settings/disable");
      expect(off.status).toBe(200);
      expect((await jsonAs<AgentSettingsView>(off)).settings).toMatchObject({
        enabled: false,
        writeEnabled: false,
        deleteEnabled: false,
      });

      expect(await bodyOf(await put({ enabled: true }))).toMatchObject({
        code: "IDENTITY_REQUIRED",
      });
      const on = await put({ enabled: true, identity: { password: PASSWORD } });
      expect(on.status, (await bodyOf(on)).error).toBe(200);
      expect((await jsonAs<AgentSettingsView>(on)).settings.enabled).toBe(true);

      const tighten = await put({ toolSets: [] });
      expect((await jsonAs<AgentSettingsView>(tighten)).settings.toolSets).toEqual(["basico"]);
    });

    it("o proprietário vê quem aceitou o termo; os demais, não", async () => {
      const mine = await jsonAs<AgentSettingsView>(await send(boss, "GET", "/settings"));
      const theirs = await jsonAs<AgentSettingsView>(await send(member, "GET", "/settings"));

      expect(mine.settings.terms?.acceptedBy).toBe(boss.id);
      expect(theirs.settings.terms?.acceptedBy).toBeNull();
      expect(theirs.terms.title).toContain("modelo");
    });

    it("gatilho e resposta automática exigem a feature própria do plano", async () => {
      const response = await send(boss, "PUT", "/settings", {
        automationEnabled: true,
        identity: { password: PASSWORD },
      });

      expect(await bodyOf(response)).toMatchObject({ code: "FEATURE_NOT_IN_PLAN" });
    });
  });

  describe("rascunho e publicação", () => {
    it("cria em rascunho, com slug do nome, e quem só lê não recebe o rascunho", async () => {
      const first = await createAgent(admin, "Atendimento da Clínica");
      const second = await createAgent(admin, "Atendimento da Clínica");

      expect(await readAgent(admin, first)).toMatchObject({
        slug: "atendimento-da-clinica",
        status: "draft",
        activeVersion: null,
        draft: { definition: { instructions: "", surfaces: ["chat"] }, hasChanges: true },
      });
      expect((await readAgent(admin, second)).slug).toBe("atendimento-da-clinica-2");
      expect((await readAgent(member, first)).draft).toBeNull();
      expect(await auditOf(first)).toEqual(["agent.created"]);

      const taken = await send(admin, "PATCH", `/${second}`, { slug: "atendimento-da-clinica" });
      expect(await bodyOf(taken)).toMatchObject({ code: "AGENT_SLUG_TAKEN" });
    });

    it("a segunda gravação sobre o mesmo rascunho responde 409 e não sobrescreve", async () => {
      const id = await createAgent(admin);
      const { draft } = await readAgent(admin, id);
      const put = (instructions: string) =>
        send(admin, "PUT", `/${id}/draft`, {
          definition: { ...draft?.definition, instructions },
          draftUpdatedAt: draft?.updatedAt,
        });

      expect((await put("primeira")).status).toBe(200);
      const second = await put("segunda");

      expect(second.status).toBe(409);
      expect(await bodyOf(second)).toMatchObject({ code: "AGENT_DRAFT_CONFLICT" });
      expect((await readAgent(admin, id)).draft?.definition.instructions).toBe("primeira");
    });

    it("recusa credencial nas instruções e não a guarda", async () => {
      const id = await createAgent(admin);

      const response = await saveDraft(admin, id, {
        instructions: "Use a chave sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789",
      });

      expect(response.status).toBe(400);
      expect(await bodyOf(response)).toMatchObject({ code: "AGENT_INVALID" });
      expect((await readAgent(admin, id)).draft?.definition.instructions).toBe("");
    });

    it("não publica incompleto nem com ferramenta que o registro não tem", async () => {
      const id = await createAgent(admin);
      expect(await bodyOf(await publish(admin, id))).toMatchObject({ code: "AGENT_INVALID" });

      await saveDraft(admin, id, { instructions: "Oi", model, toolSets: ["clientes"] });
      const preview = await previewOf(admin, id);

      expect(preview.issues).toContainEqual(
        expect.objectContaining({ code: "AGENT_TOOL_SET_UNKNOWN", level: "refuse" }),
      );
      expect((await publish(admin, id)).status).toBe(400);
    });

    it("publica, versiona, só publica o que mudou e volta a uma versão pelo rascunho", async () => {
      const { id, version } = await publishAgent(admin, model);
      expect(version.number).toBe(1);

      const same = await publish(admin, id);
      expect(await bodyOf(same)).toMatchObject({ code: "AGENT_NOTHING_TO_PUBLISH" });

      await saveDraft(admin, id, { instructions: "Segunda versão." });
      const stale = await send(admin, "POST", `/${id}/publish`, {
        definitionHash: "0".repeat(64),
      });
      expect(await bodyOf(stale)).toMatchObject({ code: "AGENT_DRAFT_CONFLICT" });
      expect((await publish(admin, id)).status).toBe(200);

      const { versions } = await jsonAs<{ versions: AgentVersionSummary[] }>(
        await send(member, "GET", `/${id}/versions`),
      );
      expect(versions.map((item) => item.number)).toEqual([2, 1]);
      expect(versions[0]).toMatchObject({ active: true, changedFields: ["instructions"] });

      const restored = await send(admin, "POST", `/${id}/versions/${version.id}/restore`);
      expect(restored.status).toBe(200);
      const after = await readAgent(admin, id);
      expect(after.draft).toMatchObject({
        baseVersion: 1,
        hasChanges: true,
        definition: { instructions: "Responda com educação." },
      });
      expect(after.activeVersion?.number).toBe(2);

      expect(await auditOf(id)).toEqual(["agent.created", "agent.published", "agent.published"]);
    });

    it("a versão publicada é imutável no banco", async () => {
      const { version } = await publishAgent(admin, model);

      await expect(
        owner.begin(async (tx) => {
          await tx`select set_config('app.bypass_tenant', 'on', true)`;
          await tx`update agent_version set number = 9 where id = ${version.id}`;
        }),
      ).rejects.toThrow();
    });

    it("a lista mostra a versão ativa e não lê o rascunho de quem não publicou", async () => {
      const { id } = await publishAgent(admin, model, { name: "Na lista" });
      const draft = await createAgent(admin, "Só rascunho");
      await saveDraft(admin, draft, { surfaces: ["action"] });

      const { agents } = await jsonAs<{ agents: AgentListItem[] }>(await send(member, "GET", ""));
      const byId = new Map(agents.map((item) => [item.id, item]));

      expect(byId.get(id)).toMatchObject({ activeVersion: 1, surfaces: ["chat"] });
      expect(byId.get(draft)).toMatchObject({ activeVersion: null, surfaces: [], audience: null });
    });
  });

  describe("sub-agentes, arquivo e exclusão", () => {
    it("recusa o ciclo ao salvar, com o caminho, e não exclui sub-agente em uso", async () => {
      const child = await publishAgent(admin, model, { name: "Filho" });
      const parent = await publishAgent(admin, model, {
        name: "Pai",
        subagents: [{ agentId: child.id, alias: "filho", description: "Consulta o filho" }],
      });

      const cycle = await saveDraft(admin, child.id, {
        subagents: [{ agentId: parent.id, alias: "pai", description: "Volta ao pai" }],
      });
      const body = await bodyOf(cycle);
      expect(body.code).toBe("AGENT_INVALID");
      expect(body.error).toContain("Filho → Pai → Filho");

      const blocked = await send(admin, "DELETE", `/${child.id}`);
      expect(blocked.status).toBe(409);
      expect(await bodyOf(blocked)).toMatchObject({ code: "AGENT_IN_USE" });

      expect((await send(admin, "DELETE", `/${parent.id}`)).status).toBe(200);
      expect((await send(admin, "DELETE", `/${child.id}`)).status).toBe(200);
      expect((await send(admin, "GET", `/${child.id}`)).status).toBe(404);
      expect(await auditOf(child.id)).toContain("agent.deleted");
    });

    it("duplica o rascunho, arquiva, não publica arquivado e restaura", async () => {
      const { id } = await publishAgent(admin, model, { name: "Original" });

      const copy = await jsonAs<{ id: string }>(await send(admin, "POST", `/${id}/duplicate`));
      expect(await readAgent(admin, copy.id)).toMatchObject({
        name: "Original (cópia)",
        status: "draft",
        draft: { definition: { instructions: "Responda com educação." } },
      });

      expect((await send(admin, "POST", `/${id}/archive`)).status).toBe(200);
      await saveDraft(admin, id, { instructions: "Outra." });
      expect(await bodyOf(await publish(admin, id))).toMatchObject({ code: "AGENT_ARCHIVED" });

      expect((await send(admin, "POST", `/${id}/restore`)).status).toBe(200);
      expect((await readAgent(admin, id)).status).toBe("published");
      expect(await auditOf(id)).toEqual([
        "agent.created",
        "agent.published",
        "agent.archived",
        "agent.restored",
      ]);
    });
  });

  it("com AGENTS_ENABLED desligado, tudo é 404 e /api/me não anuncia o módulo", async () => {
    const me = await bodyOf(await call("GET", "/api/me", { cookie: boss.cookie }));
    expect(me.agents).toBe(true);
    expect(me.limits).toMatchObject({ agents: 20, agent_runs_month: 0 });

    const restore = overrideEnv({ AGENTS_ENABLED: false });
    try {
      for (const path of ["", "/settings", "/usage"]) {
        expect((await send(boss, "GET", path)).status).toBe(404);
      }
      const off = await bodyOf(await call("GET", "/api/me", { cookie: boss.cookie }));
      expect(off.agents).toBeUndefined();
    } finally {
      restore();
    }
  });
});
