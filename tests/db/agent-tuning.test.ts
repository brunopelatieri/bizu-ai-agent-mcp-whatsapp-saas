import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { resetEnvForTests } from "@/lib/env";
import { executeDeletion } from "@/lib/lgpd/deletion";
import { buildExportFiles } from "@/lib/lgpd/export";
import type { AgentPromptPreview } from "@/lib/schemas/agent-runs";
import type { AgentExampleList } from "@/lib/schemas/agent-tuning";
import { addPerson, createAgent, jsonAs, publishAgent } from "./agent-helpers";
import {
  codeOf,
  personWith,
  runningOrg,
  type RunningOrg,
  runOnce,
  script,
} from "./agent-run-helpers";
import { clearAi, overrideEnv } from "./ai-helpers";
import { asPlatform, makePlatformUser } from "./billing-helpers";
import { applyCookies, PASSWORD } from "./security-helpers";
import { call, cleanUp, connectOwner, type TestUser } from "./tenant-helpers";

/** Exemplos dos agentes (EV1): quem escreve, o que chega ao modelo, "virar exemplo" e a LGPD. */

let owner: postgres.Sql;
let org: RunningOrg;
let restoreEnv = () => {};

/** O padrão da suíte é desligado (`vitest.db.config.ts`); este arquivo liga. */
const enableTuning = (enabled = true) => {
  process.env.AGENT_TUNING_ENABLED = String(enabled);
  resetEnvForTests();
};

beforeAll(async () => {
  enableTuning();
  owner = connectOwner();
  restoreEnv = overrideEnv({ AI_OPENROUTER_API_KEY: "chave-de-teste", AI_RATE_PER_MIN: 1000 });
  org = await runningOrg(owner, { runs: 1000 });
}, 60_000);

afterAll(async () => {
  restoreEnv();
  setAiProvidersForTests(undefined);
  await clearAi();
  await cleanUp(owner);
  await owner.end();
  enableTuning(false);
});

const base = (agentId = org.agentId) => `/api/agents/${agentId}/examples`;

/** Cada teste num agente seu: o cadastro publicado da organização, sem exemplos. */
async function freshAgent(user: TestUser = org.boss) {
  return createAgent(user, `Agente ${crypto.randomUUID().slice(0, 8)}`);
}

async function add(user: TestUser, agentId: string, input: string, output = `resposta: ${input}`) {
  const response = await call("POST", base(agentId), { cookie: user.cookie, body: { input, output } });
  expect(response.status, await response.clone().text()).toBe(201);
  return (await jsonAs<{ id: string }>(response)).id;
}

async function listOf(user: TestUser, agentId: string) {
  const response = await call("GET", base(agentId), { cookie: user.cookie });
  expect(response.status, await response.clone().text()).toBe(200);
  return jsonAs<AgentExampleList>(response);
}

async function approve(user: TestUser, agentId: string, id: string) {
  const { examples } = await listOf(user, agentId);
  const contentHash = examples.find((example) => example.id === id)?.contentHash;

  return call("POST", `${base(agentId)}/${id}/approve`, {
    cookie: user.cookie,
    body: { contentHash },
  });
}

async function approved(user: TestUser, agentId: string, input: string) {
  const id = await add(user, agentId, input);
  expect((await approve(user, agentId, id)).status).toBe(200);
  return id;
}

async function instructionsOf(user: TestUser, agentId: string) {
  const response = await call("POST", `/api/agents/${agentId}/playground/preview`, {
    cookie: user.cookie,
    body: { version: "draft" },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await jsonAs<{ preview: AgentPromptPreview }>(response)).preview.instructions;
}

const hashOf = async (runId: string) => {
  const [row] = await asPlatform(
    owner,
    (tx) => tx<{ examples_hash: string | null }[]>`
      select examples_hash from agent_run where id = ${runId}`,
  );
  return row?.examples_hash;
};

const examplesIn = async (column: "tenant_id" | "agent_id", id: string) => {
  const [row] = await asPlatform(
    owner,
    (tx) => tx<{ total: number }[]>`
      select count(*)::int as total from agent_example where ${tx(column)} = ${id}`,
  );
  return row?.total ?? 0;
};

describe("o que chega ao modelo", () => {
  it("três cadastrados e dois aprovados: só os dois entram, e o hash vai à execução", async () => {
    const { boss } = org;
    const agentId = org.agentId;
    const first = await add(boss, agentId, "primeiro-pedido");
    const second = await add(boss, agentId, "segundo-pedido");
    await add(boss, agentId, "terceiro-pedido");

    expect((await listOf(boss, agentId)).examples.map(({ status }) => status)).toEqual([
      "draft",
      "draft",
      "draft",
    ]);
    expect(await instructionsOf(boss, agentId)).not.toContain("<exemplos>");
    script([{ text: "a" }]);
    expect(await hashOf((await runOnce(boss, agentId)).runId)).toBeNull();

    const unread = await call("POST", `${base()}/${first}/approve`, {
      cookie: boss.cookie,
      body: { contentHash: "0".repeat(64) },
    });
    expect(await codeOf(unread)).toEqual([409, "AGENT_EXAMPLE_CHANGED"]);
    expect((await approve(boss, agentId, first)).status).toBe(200);
    expect((await approve(boss, agentId, second)).status).toBe(200);

    const text = await instructionsOf(boss, agentId);
    expect(text).toContain("primeiro-pedido");
    expect(text).toContain("segundo-pedido");
    expect(text).not.toContain("terceiro-pedido");
    // Depois do papel do agente e antes das regras finais e do contexto.
    expect(text.indexOf("</instrucoes_do_agente>")).toBeLessThan(text.indexOf("<exemplos>"));
    expect(text.indexOf("</exemplos>")).toBeLessThan(text.indexOf("Regras finais:"));

    const provider = script([{ text: "b" }]);
    const run = await runOnce(boss, agentId);
    expect(JSON.stringify(provider.calls[0]?.options.prompt)).toContain("primeiro-pedido");
    const hash = await hashOf(run.runId);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);

    // Mudar a ordem muda o que o modelo recebe, e o hash.
    const order = await call("PUT", `${base()}/order`, {
      cookie: boss.cookie,
      body: { ids: [second, first] },
    });
    expect(order.status, await order.clone().text()).toBe(200);
    const swapped = await instructionsOf(boss, agentId);
    expect(swapped.indexOf("segundo-pedido")).toBeLessThan(swapped.indexOf("primeiro-pedido"));
    script([{ text: "c" }]);
    expect(await hashOf((await runOnce(boss, agentId)).runId)).not.toBe(hash);

    const stale = await call("PUT", `${base()}/order`, {
      cookie: boss.cookie,
      body: { ids: [first] },
    });
    expect(await codeOf(stale)).toEqual([409, "AGENT_EXAMPLE_ORDER_STALE"]);

    // Texto novo volta a rascunho; arquivado e excluído saem.
    const edit = await call("PATCH", `${base()}/${first}`, {
      cookie: boss.cookie,
      body: { input: "primeiro-editado", output: "outra" },
    });
    expect(edit.status).toBe(200);
    expect(await instructionsOf(boss, agentId)).not.toMatch(/primeiro-/);
    expect(
      (await call("POST", `${base()}/${second}/archive`, { cookie: boss.cookie })).status,
    ).toBe(200);
    expect(await instructionsOf(boss, agentId)).not.toContain("<exemplos>");
    expect((await call("DELETE", `${base()}/${first}`, { cookie: boss.cookie })).status).toBe(200);
    expect((await call("DELETE", `${base()}/${first}`, { cookie: boss.cookie })).status).toBe(404);
  });

  it("a lista diz quem entra quando passa do teto", async () => {
    const agentId = await freshAgent();
    for (let index = 0; index < 9; index += 1) await approved(org.boss, agentId, `pedido ${index}`);

    const { examples, prompt } = await listOf(org.boss, agentId);

    expect(prompt.count).toBe(8);
    expect(examples.filter(({ inPrompt }) => inPrompt)).toHaveLength(8);
    expect(examples.at(-1)).toMatchObject({ input: "pedido 8", inPrompt: false });
  });
});

describe("texto recusado e sinalizado", () => {
  it("credencial não entra, na criação nem na edição; dado pessoal é sinalizado", async () => {
    const agentId = await freshAgent();
    const key = `sk-${"a1".repeat(20)}`;
    const refused = await call("POST", base(agentId), {
      cookie: org.boss.cookie,
      body: { input: "chave?", output: key },
    });
    expect(await codeOf(refused)).toEqual([400, "AGENT_EXAMPLE_CREDENTIAL"]);

    const id = await add(org.boss, agentId, "Meu CPF é 529.982.247-25");
    const edit = await call("PATCH", `${base(agentId)}/${id}`, {
      cookie: org.boss.cookie,
      body: { input: key, output: "ok" },
    });
    expect(await codeOf(edit)).toEqual([400, "AGENT_EXAMPLE_CREDENTIAL"]);
    expect((await listOf(org.boss, agentId)).examples).toMatchObject([{ piiFlags: ["cpf"] }]);
  });

  it("importa as linhas boas como rascunho e diz as recusadas", async () => {
    const agentId = await freshAgent();
    const content = [
      JSON.stringify({ input: "um", output: "1" }),
      "quebrada",
      JSON.stringify({ input: "dois", output: "2" }),
    ].join("\n");

    const response = await call("POST", `${base(agentId)}/import`, {
      cookie: org.boss.cookie,
      body: { content },
    });

    expect(response.status, await response.clone().text()).toBe(200);
    expect(await jsonAs(response)).toEqual({
      imported: 2,
      refused: [{ line: 2, reason: "json" }],
    });
    // A mais nova primeiro: as linhas do arquivo guardam a ordem.
    expect(
      (await listOf(org.boss, agentId)).examples.map(({ input, status, source }) => [
        input,
        status,
        source,
      ]),
    ).toEqual([
      ["dois", "draft", "import"],
      ["um", "draft", "import"],
    ]);

    const other = await runningOrg(owner);
    const alheio = await call("POST", `${base(agentId)}/import`, {
      cookie: other.boss.cookie,
      body: { content: "quebrada" },
    });
    expect(alheio.status).toBe(404);
  });
});

/** Todas as rotas do módulo, com ids quaisquer. */
const routes = (agentId: string, exampleId: string, runId: string) =>
  [
    ["GET", base(agentId)],
    ["POST", base(agentId), { input: "a", output: "b" }],
    ["POST", `${base(agentId)}/import`, { content: '{"input":"a","output":"b"}' }],
    ["PUT", `${base(agentId)}/order`, { ids: [] }],
    ["PATCH", `${base(agentId)}/${exampleId}`, { input: "a", output: "b" }],
    ["DELETE", `${base(agentId)}/${exampleId}`],
    ["POST", `${base(agentId)}/${exampleId}/approve`, { contentHash: "0".repeat(64) }],
    ["POST", `${base(agentId)}/${exampleId}/archive`],
    ["POST", `/api/agents/runs/${runId}/promote`, { as: "example", input: "a", output: "b" }],
  ] as const;

async function statuses(cookie: string | undefined, list: ReturnType<typeof routes>) {
  const found: unknown[] = [];
  for (const [method, path, body] of list) {
    const response = await call(method, path, { cookie, body });
    found.push([method, path, response.status]);
  }
  return found;
}
const all = (list: ReturnType<typeof routes>, status: number) =>
  list.map(([method, path]) => [method, path, status]);

describe("quem pode", () => {
  let agentId: string;
  let exampleId: string;
  let runId: string;

  beforeAll(async () => {
    agentId = org.agentId;
    exampleId = await add(org.boss, agentId, "guardado");
    script([{ text: "a" }]);
    ({ runId } = await runOnce(org.boss, agentId));
  });

  it("sem sessão é 401, e sem agent:manage é 403 em tudo", async () => {
    const list = routes(agentId, exampleId, runId);
    const reader = await personWith(owner, org.boss, org.tenantId, ["agent:read", "agent:run"]);
    const member = await addPerson(owner, org.tenantId, "member");

    expect(await statuses(undefined, list)).toEqual(all(list, 401));
    for (const person of [reader, member]) {
      expect(await statuses(person.cookie, list)).toEqual(all(list, 403));
    }
  });

  it("outra organização não lê, não escreve e não promove", async () => {
    const other = await runningOrg(owner);
    const list = routes(agentId, exampleId, runId);

    expect(await statuses(other.boss.cookie, list)).toEqual(all(list, 404));
    // O exemplo de uma organização não existe no agente da outra.
    const crossed = await call("DELETE", `${base(other.agentId)}/${exampleId}`, {
      cookie: other.boss.cookie,
    });
    expect(crossed.status).toBe(404);
    expect(await examplesIn("agent_id", other.agentId)).toBe(0);
    expect((await listOf(org.boss, agentId)).examples.map(({ input }) => input)).toContain(
      "guardado",
    );
  });

  it("o suporte personificado não lê nem escreve", async () => {
    const support = await makePlatformUser(owner, "platform_support");
    const grant = await call("POST", "/api/tenant/support-grant", {
      cookie: org.boss.cookie,
      body: { hours: 1 },
    });
    expect(grant.status).toBe(201);
    const entered = await call("POST", "/api/admin/impersonate", {
      cookie: support.cookie,
      body: { userId: org.boss.id, tenantId: org.tenantId },
    });
    expect(entered.status, await entered.clone().text()).toBe(200);
    const list = routes(agentId, exampleId, runId);

    expect(await statuses(applyCookies(support.cookie, entered), list)).toEqual(all(list, 403));
  });

  it("com o módulo desligado tudo é 404 e o bloco some", async () => {
    // Publicado, para a prévia ter modelo.
    const { id: own } = await publishAgent(org.boss, org.model, { name: "Desliga" });
    await approved(org.boss, own, "some-quando-desliga");
    const restore = overrideEnv({ AGENT_TUNING_ENABLED: false });

    try {
      const list = routes(agentId, exampleId, runId);
      expect(await statuses(org.boss.cookie, list)).toEqual(all(list, 404));
      expect(await instructionsOf(org.boss, own)).not.toContain("some-quando-desliga");
    } finally {
      restore();
    }
    expect(await instructionsOf(org.boss, own)).toContain("some-quando-desliga");
  });

  it("organização em somente leitura só lê", async () => {
    const at = await runningOrg(owner);
    const id = await add(at.boss, at.agentId, "antes");
    await asPlatform(owner, async (tx) => {
      await tx`update subscription set status = 'expired' where tenant_id = ${at.tenantId}`;
      await tx`update organization set access_mode = 'read_only' where id = ${at.tenantId}`;
    });

    expect((await listOf(at.boss, at.agentId)).examples).toHaveLength(1);
    const write = await call("DELETE", `${base(at.agentId)}/${id}`, { cookie: at.boss.cookie });
    expect(await codeOf(write)).toEqual([403, "TENANT_READ_ONLY"]);
  });
});

describe("virar exemplo", () => {
  const promote = (user: TestUser, runId: string) =>
    call("POST", `/api/agents/runs/${runId}/promote`, {
      cookie: user.cookie,
      body: { as: "example", input: "pedido da execução", output: "resposta corrigida" },
    });
  const set = (runId: string, values: Record<string, unknown>) =>
    asPlatform(owner, (tx) => tx`update agent_run set ${tx(values)} where id = ${runId}`);

  let runner: TestUser;
  let manager: TestUser;

  beforeAll(async () => {
    runner = await personWith(owner, org.boss, org.tenantId, ["agent:read", "agent:manage"]);
    manager = await personWith(owner, org.boss, org.tenantId, ["agent:read", "agent:manage"]);
  });

  const runBy = async (person: TestUser, agentId = org.agentId) => {
    script([{ text: "resposta do modelo" }]);
    return (await runOnce(person, agentId)).runId;
  };

  it("teste: só quem rodou, nem o proprietário", async () => {
    const agentId = await freshAgent();
    // O agente novo não está publicado: o teste roda o rascunho.
    const runId = await runBy(runner);
    await set(runId, { agent_id: agentId });

    for (const person of [manager, org.boss]) {
      expect((await promote(person, runId)).status).toBe(404);
    }
    expect((await promote(runner, runId)).status).toBe(201);
    expect((await listOf(org.boss, agentId)).examples).toMatchObject([
      { input: "pedido da execução", status: "draft", source: "playground" },
    ]);
  });

  it("botão no produto ou gatilho: quem lê o conteúdo; conversa e avaliação, ninguém", async () => {
    for (const mode of ["action", "trigger"]) {
      const runId = await runBy(runner);
      await set(runId, { mode });
      expect([mode, (await promote(manager, runId)).status]).toEqual([mode, 404]);
      expect([mode, (await promote(runner, runId)).status]).toEqual([mode, 201]);
      expect([mode, (await promote(org.boss, runId)).status]).toEqual([mode, 201]);
    }
    for (const mode of ["chat", "eval"]) {
      const runId = await runBy(runner);
      // Conversa não guarda texto na execução (restrição do banco).
      await set(runId, mode === "chat" ? { mode, input: null, output: null } : { mode });
      for (const person of [runner, org.boss]) {
        expect([mode, (await promote(person, runId)).status]).toEqual([mode, 404]);
      }
    }
  });

  it("sem agent:manage não promove nem a própria, e conteúdo apagado não se copia", async () => {
    const reader = await personWith(owner, org.boss, org.tenantId, ["agent:read", "agent:run"]);
    const runId = await runBy(runner);
    await set(runId, { user_id: reader.id });
    expect((await promote(reader, runId)).status).toBe(403);

    await set(runId, { user_id: runner.id });
    const erased = await call("DELETE", `/api/agents/runs/${runId}/content`, {
      cookie: runner.cookie,
    });
    expect(erased.status).toBe(200);
    expect(await codeOf(await promote(runner, runId))).toEqual([409, "AGENT_RUN_CONTENT_GONE"]);
  });
});

describe("LGPD dos exemplos", () => {
  async function exported(person: TestUser) {
    const files = await buildExportFiles({ type: "user", id: person.id });
    const file = files.find(({ name }) => name.startsWith("agentes-"));

    return file ? JSON.parse(file.data.toString("utf8")) : null;
  }
  async function erase(subjectId: string) {
    const [request] = await asPlatform(
      owner,
      (tx) => tx<{ id: string }[]>`
        update deletion_request set scheduled_for = now() - interval '1 day'
        where subject_id = ${subjectId} and status = 'pending' returning id`,
    );
    return executeDeletion(request?.id ?? "");
  }

  it("a exportação leva, com o módulo ligado ou desligado", async () => {
    const at = await runningOrg(owner);
    await approved(at.boss, at.agentId, "vai-na-exportacao");
    const expected = [
      {
        pedido: "vai-na-exportacao",
        respostaIdeal: "resposta: vai-na-exportacao",
        situacao: "approved",
        origem: "manual",
      },
    ];

    expect((await exported(at.boss)).agentes[0].exemplos).toMatchObject(expected);

    const before = process.env.AGENTS_ENABLED;
    process.env.AGENTS_ENABLED = "false";
    enableTuning(false);
    try {
      expect((await exported(at.boss)).agentes[0].exemplos).toMatchObject(expected);
    } finally {
      process.env.AGENTS_ENABLED = before;
      enableTuning();
    }
  });

  it("excluir a conta solta o nome; excluir o agente ou a organização apaga", async () => {
    const at = await runningOrg(owner);
    const admin = await addPerson(owner, at.tenantId, "admin");
    await approved(admin, at.agentId, "do-admin");

    const removed = await call("DELETE", "/api/me", {
      cookie: admin.cookie,
      body: { password: PASSWORD },
    });
    expect(removed.status).toBeLessThan(300);
    expect(await erase(admin.id)).toBe("executed");
    const [row] = await asPlatform(
      owner,
      (tx) => tx<{ created_by: string | null; approved_by: string | null; input: string }[]>`
        select created_by, approved_by, input from agent_example where agent_id = ${at.agentId}`,
    );
    expect(row).toEqual({ created_by: null, approved_by: null, input: "do-admin" });

    const other = await freshAgent(at.boss);
    await add(at.boss, other, "do-outro");
    const deleted = await call("DELETE", `/api/agents/${other}`, { cookie: at.boss.cookie });
    expect(deleted.status, await deleted.clone().text()).toBeLessThan(300);
    expect(await examplesIn("agent_id", other)).toBe(0);

    const closed = await call("DELETE", "/api/tenant", {
      cookie: at.boss.cookie,
      body: { password: PASSWORD },
    });
    expect(closed.status).toBeLessThan(300);
    expect(await erase(at.tenantId)).toBe("executed");
    expect(await examplesIn("tenant_id", at.tenantId)).toBe(0);
  });
});
