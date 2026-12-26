import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import type { AgentOptions } from "@/lib/schemas/agent";
import type { AgentPromptPreview } from "@/lib/schemas/agent-runs";
import { addPerson, jsonAs, publishAgent } from "./agent-helpers";
import {
  codeOf,
  detailOf,
  endOf,
  eventsOf,
  personWith,
  play,
  runningOrg,
  type RunningOrg,
  runOnce,
  runsOf,
  script,
} from "./agent-run-helpers";
import { clearAi, overrideEnv } from "./ai-helpers";
import { asPlatform } from "./billing-helpers";
import { call, cleanUp, connectOwner, type TestUser } from "./tenant-helpers";

/** O agente nunca alcança mais que a pessoa, nem depois de começar. */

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

const offered = (provider: ReturnType<typeof script>, index = 0) =>
  (provider.calls[index]?.options.tools ?? []).map(({ name }) => name).sort();
const search = { tools: [{ name: "buscar_clientes", input: { busca: "Ana" } }] };

/** Cada caso conta os próprios testes por minuto: as pessoas são novas. */
const manager = (...extra: string[]) =>
  personWith(owner, org.boss, org.tenantId, ["agent:read", "agent:manage", ...extra]);

describe("quem roda", () => {
  it("o teste exige administrar agentes", async () => {
    const provider = script([{ text: "não" }]);
    const reader = await personWith(owner, org.boss, org.tenantId, ["agent:read", "agent:run"]);
    const member = await addPerson(owner, org.tenantId, "member");

    for (const person of [reader, member]) {
      expect((await play(person, org.agentId)).status).toBe(403);
      const preview = await call("POST", `/api/agents/${org.agentId}/playground/preview`, {
        cookie: person.cookie,
        body: { version: "draft" },
      });
      expect(preview.status).toBe(403);
    }
    expect(provider.calls).toHaveLength(0);
  });

  it("outra organização não roda, não vê a prévia nem a execução", async () => {
    script([{ text: "Oi." }]);
    const { runId } = await runOnce(org.boss, org.agentId);
    const other = await runningOrg(owner);
    const provider = script([{ text: "não" }]);

    expect((await play(other.boss, org.agentId)).status).toBe(404);
    for (const [method, path] of [
      ["GET", `/api/agents/runs/${runId}`],
      ["POST", `/api/agents/runs/${runId}/stop`],
      ["DELETE", `/api/agents/runs/${runId}/content`],
    ] as const) {
      const response = await call(method, path, { cookie: other.boss.cookie });
      expect([path, response.status]).toEqual([path, 404]);
    }
    const list = await call("GET", "/api/agents/runs", { cookie: other.boss.cookie });
    expect(await jsonAs(list)).toEqual({ runs: [], nextCursor: null });
    expect(provider.calls).toHaveLength(0);
  });
});

describe("o que o modelo recebe", () => {
  it("são as ferramentas da pessoa, e a prévia mostra as mesmas", async () => {
    const provider = script([{ text: "a" }, { text: "b" }]);
    const able = await manager("customer:read");
    const unable = await manager();
    await runOnce(able, org.agentId);
    await runOnce(unable, org.agentId);

    expect(offered(provider, 0)).toContain("buscar_clientes");
    expect(offered(provider, 1)).not.toContain("buscar_clientes");

    const preview = async (person: TestUser) => {
      const response = await call("POST", `/api/agents/${org.agentId}/playground/preview`, {
        cookie: person.cookie,
        body: { version: "active" },
      });
      expect(response.status).toBe(200);
      return (await jsonAs<{ preview: AgentPromptPreview }>(response)).preview.tools
        .map(({ name }) => name)
        .sort();
    };
    expect(await preview(able)).toEqual(offered(provider, 0));
    expect(await preview(unable)).toEqual(offered(provider, 1));
  });

  it("a ferramenta roda como a pessoa, e o que terceiros escreveram vai marcado", async () => {
    const provider = script([search, { text: "Há uma Ana." }]);
    const person = await manager("customer:read");
    const run = await runOnce(person, org.agentId);

    const sent = JSON.stringify(provider.calls[1]?.options.prompt);
    expect(sent).toContain("Ana Souza");
    expect(sent).toContain("third_party_content");
    const [call] = await asPlatform(
      owner,
      (tx) => tx`select user_id, via, via_id, outcome from tool_call where via_id = ${run.runId}`,
    );
    expect(call).toMatchObject({ user_id: person.id, via: "agent", outcome: "ok" });
  });

  it("modelo que inventa uma ferramenta que a pessoa não tem não a executa", async () => {
    script([search, { text: "Não consegui." }]);
    const run = await runOnce(await manager(), org.agentId);
    const calls = await asPlatform(
      owner,
      (tx) => tx`select 1 from tool_call where via_id = ${run.runId} and outcome = 'ok'`,
    );

    expect(calls).toHaveLength(0);
  });
});

describe("acesso que muda no meio", () => {
  const settings = (changes: Record<string, unknown>) =>
    asPlatform(
      owner,
      (tx) => tx`update agent_tenant_setting set ${tx(changes)} where tenant_id = ${org.tenantId}`,
    );
  const mode = (value: string) =>
    asPlatform(owner, (tx) => tx`update organization set access_mode = ${value} where id = ${org.tenantId}`);
  const require2fa = (on: boolean) =>
    asPlatform(
      owner,
      (tx) => tx`update organization set settings = coalesce(settings, '{}'::jsonb) || ${tx.json({ require_2fa: on })}
        where id = ${org.tenantId}`,
    );
  const platform = (enabled: boolean) =>
    owner`insert into platform_setting (key, value) values ('agents', ${owner.json({ enabled })})
      on conflict (key) do update set value = excluded.value`;

  it.each<[string, (person: TestUser) => PromiseLike<unknown>, () => PromiseLike<unknown>, string]>([
    ["sessão encerrada", ({ id }) => owner`delete from session where user_id = ${id}`, async () => {}, "AGENT_ACCESS_LOST"],
    ["removida da equipe", ({ id }) => owner`delete from member where user_id = ${id}`, async () => {}, "AGENT_ACCESS_LOST"],
    ["papel rebaixado", ({ id }) => owner`update member set role = 'member' where user_id = ${id}`, async () => {}, "AGENT_ACCESS_LOST"],
    ["conta banida", ({ id }) => owner`update "user" set banned = true where id = ${id}`, async () => {}, "AGENT_ACCESS_LOST"],
    ["2FA passou a ser exigido", () => require2fa(true), () => require2fa(false), "AGENT_ACCESS_LOST"],
    ["área fora do teto", () => settings({ personal_data_enabled: false }), () => settings({ personal_data_enabled: true }), "AGENT_ACCESS_LOST"],
    ["agentes desligados", () => settings({ enabled: false }), () => settings({ enabled: true }), "AGENTS_DISABLED"],
    ["somente leitura", () => mode("read_only"), () => mode("full"), "TENANT_READ_ONLY"],
    ["freio da plataforma", () => platform(false), () => owner`delete from platform_setting where key = 'agents'`, "AGENT_PLATFORM_DISABLED"],
  ])("%s: a execução para", async (_name, change, restore, code) => {
    script([{ text: "Começo ", hang: true }]);
    const person = await manager("customer:read");
    try {
      const events = await eventsOf(await play(person, org.agentId), async (event) => {
        if (event.type === "text") await change(person);
      });
      expect(endOf(events)).toMatchObject({ status: "failed", outcomeCode: code });
      expect((await runsOf(owner, org.tenantId)).at(-1)).toMatchObject({
        status: "failed",
        outcome_code: code,
      });
    } finally {
      await restore();
    }
  });
});

describe("base de conhecimento", () => {
  it("o editor só lista as bases a quem pode vê-las", async () => {
    await asPlatform(
      owner,
      (tx) => tx`insert into knowledge_base (tenant_id, name, embedding_model_ref)
        values (${org.tenantId}, 'Base do editor', 'alfa:x')`,
    );
    const listed = async (person: TestUser) => {
      const response = await call("GET", "/api/agents/options", { cookie: person.cookie });
      return (await jsonAs<AgentOptions>(response)).knowledgeBases.map(({ name }) => name);
    };

    expect(await listed(await manager("knowledge:read"))).toContain("Base do editor");
    expect(await listed(await manager())).toEqual([]);
  });

  it("o agente só enxerga as bases da versão dele", async () => {
    const [allowed] = await asPlatform(
      owner,
      (tx) => tx<{ id: string }[]>`
        insert into knowledge_base (tenant_id, name, embedding_model_ref)
        values (${org.tenantId}, 'Base permitida', 'alfa:x'), (${org.tenantId}, 'Base reservada', 'alfa:x')
        returning id`,
    );
    const agent = await publishAgent(org.boss, org.model, {
      name: "Com base",
      toolSets: ["conhecimento"],
      knowledgeBaseIds: [allowed?.id ?? ""],
    });
    const provider = script([{ tools: [{ name: "listar_bases_de_conhecimento" }] }, { text: "Uma base." }]);
    const run = await runOnce(org.boss, agent.id);

    const sent = JSON.stringify(provider.calls[1]?.options.prompt);
    expect(sent).toContain("Base permitida");
    expect(sent).not.toContain("Base reservada");
    expect((await detailOf(org.boss, run.runId)).timeline[1]).toMatchObject({ status: "ok" });
  });
});

it("o rascunho só roda no teste, e modelo que não existe é recusado sem gastar", async () => {
  const provider = script([{ text: "rascunho" }]);
  expect(await runOnce(org.boss, org.agentId, { version: "draft" })).toMatchObject({ status: "succeeded" });

  const response = await play(org.boss, org.agentId, { overrides: { model: "alfa:nao-existe" } });
  expect(await codeOf(response)).toEqual([expect.any(Number), "AI_NO_MODEL"]);
  expect(provider.calls).toHaveLength(1);
});
