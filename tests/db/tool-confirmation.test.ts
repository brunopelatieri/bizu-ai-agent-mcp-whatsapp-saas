import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { withTenant } from "@/db/rls";
import { toolConfirmation } from "@/db/schema";
import { pruneOldData } from "@/jobs/maintenance";
import { setEmailProviderForTests } from "@/lib/email/send";
import { createMemoryProvider } from "@/lib/email/providers/memory";
import { resetEnvForTests } from "@/lib/env";
import { executeDeletion } from "@/lib/lgpd/deletion";
import { seedCloudChannel, tenantScope } from "./channels-helpers";
import {
  asOwner,
  assistantWorld,
  CHATGPT,
  CLAUDE,
  connect,
  dropPlans,
  enableAssistants,
  fakeTransport,
  mcp,
  memberOf,
  rpc,
  type World,
} from "./mcp-helpers";
import { uniquePhone } from "./phone-helpers";
import { call, cleanUp, connectOwner, type TestUser } from "./tenant-helpers";
import { type WriteTarget, writeTarget } from "./tool-write-helpers";

/** A escrita pelo assistente, do pedido à auditoria, contra o banco: o código, as travas e os limites. */

const SETS = ["clientes", "atendimento"];
const OPEN = { write: true, sets: SETS, personalData: true };

let owner: postgres.Sql;
let world: World;
let channelId: string;
let claude: string;
let claudeId: string;
let target: WriteTarget;

async function open(person: TestUser, tenantId: string, app = CLAUDE, writeEnabled = true) {
  const { tokens, connectionId } = await connect(app, person.cookie, { tenantId, sets: SETS, writeEnabled });
  return { token: tokens.access_token, connectionId };
}

beforeAll(async () => {
  setEmailProviderForTests(createMemoryProvider());
  owner = connectOwner();
  await fakeTransport();
  world = await assistantWorld(owner, "Clínica Confirmação");
  await enableAssistants(owner, world.tenant.id, OPEN);
  const scope = tenantScope(world.tenant.id);
  channelId = (await seedCloudChannel(scope)).id;
  target = await writeTarget(scope, world.tenant.id, channelId);
  ({ token: claude, connectionId: claudeId } = await open(world.person, world.tenant.id));
}, 60_000);

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
});

afterAll(async () => {
  setEmailProviderForTests(undefined);
  await cleanUp(owner);
  await dropPlans(owner);
  await owner.end();
});

type Answer = { codigo?: string; confirmacao?: string; resumo?: { titulo: string; linhas: string[] } } & Record<string, unknown>;

async function use(token: string, name: string, args: Record<string, unknown>) {
  const response = await mcp(token, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = await rpc<{ isError?: boolean; content: { text: string }[] } | undefined>(response);
  if (!result) return { unknown: true, isError: true, body: {} as Answer };
  return {
    unknown: false,
    isError: result.isError ?? false,
    body: JSON.parse(result.content[0]?.text ?? "null") as Answer,
  };
}

const RENAME = "atualizar_cliente";
const nameOf = async (id = target.customerId) => {
  const [row] = await asOwner(owner, async (tx) => [...(await tx`select name from customer where id = ${id}`)]);
  return row?.name as string;
};
const rows = (viaId = claudeId) =>
  asOwner(owner, async (tx) => [
    ...(await tx`select * from tool_confirmation where via_id = ${viaId} order by created_at`),
  ]);
async function ask(args: Record<string, unknown>, token = claude) {
  const { body } = await use(token, RENAME, args);
  expect(body.codigo, JSON.stringify(body)).toBe("confirmacao_pendente");
  return body.confirmacao as string;
}

describe("o código de confirmação", () => {
  it("pedir não muda nada; confirmar muda uma vez, com a origem na auditoria", async () => {
    const args = { id: target.customerId, nome: "Maria Confirmada" };
    const before = await nameOf();
    const asked = await use(claude, RENAME, args);
    expect(asked.body.resumo?.linhas).toEqual([`Nome: de "${before}" para "Maria Confirmada"`]);
    expect(await nameOf()).toBe(before);

    const confirmacao = asked.body.confirmacao as string;
    const [saved] = await rows();
    expect(saved).toMatchObject({ status: "pending", tool: RENAME, via: "mcp", user_id: world.person.id });
    for (const secret of [confirmacao, before, "Maria Confirmada"]) {
      expect(JSON.stringify(saved)).not.toContain(secret);
    }

    expect((await use(claude, RENAME, { ...args, confirmacao })).isError).toBe(false);
    expect(await nameOf()).toBe("Maria Confirmada");
    expect((await rows())[0]).toMatchObject({ status: "executed", used_at: expect.any(Date) });
    expect((await use(claude, RENAME, { ...args, confirmacao })).body.codigo).toBe("confirmacao_invalida");

    const audited = await asOwner(owner, async (tx) => [
      ...(await tx`select action, via, via_id, actor_id from audit_log
        where target_id = ${target.customerId} and action = 'customer.updated'`),
    ]);
    expect(audited).toEqual([
      { action: "customer.updated", via: "mcp", via_id: claudeId, actor_id: world.person.id },
    ]);
  });

  it("outro argumento, outro aplicativo e outra pessoa não usam o código", async () => {
    const args = { id: target.customerId, nome: "Nome A" };
    const confirmacao = await ask(args);
    const chatgpt = await open(world.person, world.tenant.id, CHATGPT);
    const colleague = await open((await memberOf(owner, world.tenant.id)).person, world.tenant.id);

    for (const [token, changed] of [
      [claude, { ...args, nome: "Nome B" }],
      [chatgpt.token, args],
      [colleague.token, args],
    ] as const) {
      expect((await use(token, RENAME, { ...changed, confirmacao })).body.codigo).toBe("confirmacao_invalida");
    }
    expect(await nameOf()).not.toMatch(/Nome [AB]/);
    expect((await use(claude, RENAME, { ...args, confirmacao })).isError).toBe(false);
  });

  it("mudou na tela entre o pedido e o código: recusa", async () => {
    const args = { id: target.customerId, nome: "Pelo assistente" };
    const confirmacao = await ask(args);
    const screen = await call("PATCH", `/api/customers/${target.customerId}`, {
      cookie: world.person.cookie,
      body: { name: "Pela tela" },
    });
    expect(screen.status).toBe(200);
    expect((await use(claude, RENAME, { ...args, confirmacao })).body.codigo).toBe("confirmacao_invalida");
    expect(await nameOf()).toBe("Pela tela");
  });

  it("vencido: recusa", async () => {
    const args = { id: target.customerId, nome: "Tarde demais" };
    const confirmacao = await ask(args);
    await asOwner(owner, (tx) => tx`
      update tool_confirmation set expires_at = now() - interval '1 second'
      where via_id = ${claudeId} and status = 'pending'
    `);
    expect((await use(claude, RENAME, { ...args, confirmacao })).body.codigo).toBe("confirmacao_invalida");
  });

  it("duas chamadas ao mesmo tempo com o mesmo código: uma escreve", async () => {
    const args = { id: target.customerId, nome: "Uma vez só" };
    const confirmacao = await ask(args);
    const results = await Promise.all(
      Array.from({ length: 4 }, () => use(claude, RENAME, { ...args, confirmacao })),
    );
    expect(results.filter(({ isError }) => !isError)).toHaveLength(1);
    const audited = await asOwner(owner, async (tx) => [
      ...(await tx`select 1 from tool_confirmation where via_id = ${claudeId} and status = 'executed'
        and created_at > now() - interval '5 seconds'`),
    ]);
    expect(audited.length).toBeGreaterThan(0);
  });
});

describe("travas e limites", () => {
  const writes = async (token: string) =>
    (await rpc<{ tools: { name: string; annotations: { readOnlyHint: boolean } }[] }>(await mcp(token))).tools
      .filter(({ annotations }) => !annotations.readOnlyHint)
      .map(({ name }) => name);

  it("conexão só de consulta não vê nem chama escrita", async () => {
    const { person } = await memberOf(owner, world.tenant.id);
    const { token } = await open(person, world.tenant.id, CLAUDE, false);
    expect(await writes(token)).toEqual([]);
    expect((await use(token, "criar_cliente", { nome: "x", telefone: uniquePhone() })).unknown).toBe(true);
  });

  it("a organização desliga a escrita: some na hora, e o código aberto não serve", async () => {
    const args = { id: target.customerId, nome: "Depois do desligamento" };
    const confirmacao = await ask(args);
    expect(await writes(claude)).toHaveLength(11);
    await enableAssistants(owner, world.tenant.id, { ...OPEN, write: false });
    try {
      expect(await writes(claude)).toEqual([]);
      expect((await use(claude, RENAME, { ...args, confirmacao })).unknown).toBe(true);
    } finally {
      await enableAssistants(owner, world.tenant.id, OPEN);
    }
    expect(await nameOf()).not.toBe(args.nome);
  });

  it("organização em somente leitura: recusa como a tela, mesmo com o código", async () => {
    const args = { id: target.customerId, nome: "Em leitura" };
    const confirmacao = await ask(args);
    const mode = (value: string) => owner`update organization set access_mode = ${value} where id = ${world.tenant.id}`;
    await mode("read_only");
    try {
      const refused = await use(claude, RENAME, { ...args, confirmacao });
      expect(refused.body).toMatchObject({ codigo: "organizacao_bloqueada", motivo: expect.stringContaining("somente leitura") });
      const created = await use(claude, "criar_cliente", { nome: "x", telefone: uniquePhone() });
      expect(created.body.codigo).toBe("organizacao_bloqueada");
    } finally {
      await mode("full");
    }
    expect(await nameOf()).not.toBe(args.nome);
    expect((await rows()).at(-1)).toMatchObject({ status: "failed", outcome_code: "organizacao_bloqueada" });
  });

  it("limite de clientes do plano: recusa como a tela", async () => {
    const other = await assistantWorld(owner, "Clínica No Limite");
    await enableAssistants(owner, other.tenant.id, OPEN);
    const [plan] = await owner<{ id: string }[]>`
      insert into plan (slug, name, limits, features)
      values (${`mcp-teste-${crypto.randomUUID()}`}, 'Plano MCP teste', ${owner.json({ customers: 1 })}, ${["mcp"]})
      returning id
    `;
    await asOwner(owner, (tx) => tx`update subscription set plan_id = ${plan?.id as string} where tenant_id = ${other.tenant.id}`);
    const { token } = await open(other.person, other.tenant.id);
    const create = () => use(token, "criar_cliente", { nome: "Cliente", telefone: uniquePhone() });
    expect((await create()).isError).toBe(false);
    expect((await create()).body.codigo).toBe("limite_do_plano");
  });

  it("MCP_RATE_WRITE_PER_MIN: conta o pedido e a escrita, e a consulta segue", async () => {
    const { person } = await memberOf(owner, world.tenant.id);
    const { token } = await open(person, world.tenant.id);
    vi.stubEnv("MCP_RATE_WRITE_PER_MIN", "2");
    resetEnvForTests();
    const args = { id: target.customerId, nome: "Contada" };
    const confirmacao = await ask(args, token);
    expect((await use(token, RENAME, { ...args, confirmacao })).isError).toBe(false);
    expect((await use(token, RENAME, args)).body.codigo).toBe("limite_de_chamadas");
    expect((await use(token, "ler_cliente", { id: target.customerId })).isError).toBe(false);
  });
});

describe("o registro da confirmação", () => {
  it("cada organização só vê o seu; fora do escopo, nada", async () => {
    await ask({ id: target.customerId, nome: "Visível" });
    const other = await assistantWorld(owner, "Clínica Vizinha");
    expect((await withTenant(world.tenant.id, (tx) => tx.select().from(toolConfirmation))).length).toBeGreaterThan(0);
    expect(await withTenant(other.tenant.id, (tx) => tx.select().from(toolConfirmation))).toEqual([]);
    expect(await getDb().select().from(toolConfirmation)).toEqual([]);
    // Sem FORCE, o dono da tabela leria tudo.
    expect(await owner`select 1 from tool_confirmation`).toHaveLength(0);
  });

  it("revogar a conexão apaga as dela, e só as dela", async () => {
    const { person } = await memberOf(owner, world.tenant.id);
    const mine = await open(person, world.tenant.id);
    await ask({ id: target.customerId, nome: "Revogada" }, mine.token);
    expect(await rows(mine.connectionId)).toHaveLength(1);
    const kept = (await rows()).length;
    // Autorizar de novo o mesmo aplicativo revoga a conexão anterior.
    await open(person, world.tenant.id);
    expect(await rows(mine.connectionId)).toHaveLength(0);
    expect(await rows()).toHaveLength(kept);
  });

  it("a poda apaga as vencidas há mais de um dia, e só elas", async () => {
    const { person } = await memberOf(owner, world.tenant.id);
    const { token, connectionId } = await open(person, world.tenant.id);
    await ask({ id: target.customerId, nome: "Velha" }, token);
    await asOwner(owner, (tx) => tx`
      update tool_confirmation set expires_at = now() - interval '25 hours' where via_id = ${connectionId}
    `);
    await ask({ id: target.customerId, nome: "Nova" }, token);
    await pruneOldData();
    expect(await rows(connectionId)).toMatchObject([{ status: "pending" }]);
  });

  it("LGPD: a pessoa e a organização excluídas levam as suas", async () => {
    const erase = async (type: "user" | "tenant", id: string) => {
      const [row] = await asOwner(owner, async (tx) => [
        ...(await tx<{ id: string }[]>`
          insert into deletion_request (subject_type, subject_id, tenant_id, requested_by, status, scheduled_for)
          values (${type}, ${id}, ${type === "tenant" ? id : null}, ${id}, 'pending', now() - interval '1 day')
          returning id
        `),
      ]);
      await executeDeletion(row?.id as string);
    };
    const count = async (column: "user_id" | "tenant_id", id: string) =>
      (await asOwner(owner, async (tx) => [
        ...(await tx`select 1 from tool_confirmation where ${tx(column)} = ${id}`),
      ])).length;

    const { person } = await memberOf(owner, world.tenant.id);
    await ask({ id: target.customerId, nome: "Da pessoa" }, (await open(person, world.tenant.id)).token);
    // Sem a conexão no meio: a revogação também apaga, e o que se prova aqui é a exclusão.
    await asOwner(owner, (tx) => tx`update tool_confirmation set via_id = gen_random_uuid() where user_id = ${person.id}`);
    expect(await count("user_id", person.id)).toBe(1);
    await erase("user", person.id);
    expect(await count("user_id", person.id)).toBe(0);

    const other = await assistantWorld(owner, "Clínica Que Sai");
    await enableAssistants(owner, other.tenant.id, OPEN);
    const scope = tenantScope(other.tenant.id);
    const theirs = await writeTarget(scope, other.tenant.id, (await seedCloudChannel(scope)).id);
    await ask({ id: theirs.customerId, nome: "Da organização" }, (await open(other.person, other.tenant.id)).token);
    await asOwner(owner, (tx) => tx`update tool_confirmation set via_id = gen_random_uuid() where tenant_id = ${other.tenant.id}`);
    expect(await count("tenant_id", other.tenant.id)).toBe(1);
    await erase("tenant", other.tenant.id);
    expect(await count("tenant_id", other.tenant.id)).toBe(0);
  });
});
