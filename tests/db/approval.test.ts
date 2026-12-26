import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { withTenant } from "@/db/rls";
import { toolApproval } from "@/db/schema";
import { pruneOldData } from "@/jobs/maintenance";
import { ASSISTANT_NOT_ALLOWED, runAs } from "@/lib/auth/principal";
import { setEmailProviderForTests } from "@/lib/email/send";
import { createMemoryProvider } from "@/lib/email/providers/memory";
import { resetEnvForTests } from "@/lib/env";
import { formatPhoneForDisplay } from "@/lib/phone/br";
import { executeDeletion } from "@/lib/lgpd/deletion";
import type { AssistantApproval } from "@/lib/schemas/assistants";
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
  raw,
  rpc,
  type World,
} from "./mcp-helpers";
import { call, cleanUp, connectOwner, createRole, createTenant, type TestUser } from "./tenant-helpers";
import { type WriteTarget, writeTarget } from "./tool-write-helpers";

/** A exclusão pedida pelo assistente e decidida pela pessoa, da conexão MCP à auditoria, contra o banco. */

const SETS = ["clientes"];
const OPEN = { write: true, delete: true, sets: SETS, personalData: true };
const DELETES = ["excluir_campo_adicional", "excluir_cliente", "excluir_etiqueta"];
const APPROVALS = "/api/me/assistants/approvals";

let owner: postgres.Sql;
let world: World;
let channelId: string;
let claude: string;
let claudeId: string;

async function open(person: TestUser, tenantId: string, { app = CLAUDE, deleteEnabled = true } = {}) {
  const { tokens, connectionId } = await connect(app, person.cookie, { tenantId, sets: SETS, writeEnabled: true, deleteEnabled });
  return { token: tokens.access_token, connectionId };
}

beforeAll(async () => {
  // Os pedidos deste arquivo passam do limite por minuto, que `tool-confirmation.test.ts` prova.
  vi.stubEnv("MCP_RATE_WRITE_PER_MIN", "500");
  resetEnvForTests();
  setEmailProviderForTests(createMemoryProvider());
  owner = connectOwner();
  await fakeTransport();
  world = await assistantWorld(owner, "Clínica Aprovação");
  await enableAssistants(owner, world.tenant.id, OPEN);
  channelId = (await seedCloudChannel(tenantScope(world.tenant.id))).id;
  ({ token: claude, connectionId: claudeId } = await open(world.person, world.tenant.id));
}, 60_000);

// Um caso que falhou não deixa pedido esperando para o seguinte.
afterEach(() => asOwner(owner, (tx) => tx`delete from tool_approval where via_id = ${claudeId} and status = 'pending'`));

afterAll(async () => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  setEmailProviderForTests(undefined);
  await cleanUp(owner);
  await dropPlans(owner);
  await owner.end();
});

const newTarget = () => writeTarget(tenantScope(world.tenant.id), world.tenant.id, channelId);

type Answer = { codigo?: string; excluido?: boolean } & Record<string, unknown>;

async function use(token: string, name: string, args: Record<string, unknown>) {
  const response = await mcp(token, { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = await rpc<{ isError?: boolean; content: { text: string }[] } | undefined>(response);
  return result ? (JSON.parse(result.content[0]?.text ?? "null") as Answer) : ({ codigo: "desconhecida" } as Answer);
}

const listedDeletes = async (token: string) =>
  (await rpc<{ tools: { name: string }[] }>(await mcp(token))).tools
    .map(({ name }) => name)
    .filter((name) => DELETES.includes(name))
    .sort();

const rowsOf = (viaId: string) =>
  asOwner(owner, async (tx) => [
    ...(await tx`select * from tool_approval where via_id = ${viaId} order by created_at`),
  ]);

/** Pede a exclusão do cliente e devolve o id do pedido, que só o banco e a tela sabem. */
async function ask(target: WriteTarget, token = claude, viaId = claudeId) {
  const answer = await use(token, "excluir_cliente", { cliente_id: target.customerId });
  expect(answer.codigo, JSON.stringify(answer)).toBe("aprovacao_pendente");
  return (await rowsOf(viaId)).at(-1)?.id as string;
}

const decide = (id: string, decision: "approve" | "refuse" = "approve", cookie: string | undefined = world.person.cookie, origin?: string) =>
  call("POST", `${APPROVALS}/${id}/${decision}`, { cookie, origin });

async function itemsOf(cookie = world.person.cookie) {
  const response = await call("GET", APPROVALS, { cookie });
  expect(response.status, await response.clone().text()).toBe(200);
  return ((await response.json()) as { items: AssistantApproval[] }).items;
}
const pendingOf = async (cookie = world.person.cookie) =>
  ((await (await call("GET", `${APPROVALS}/count`, { cookie })).json()) as { pending: number }).pending;

const exists = async (table: "customer" | "tag" | "custom_field", id: string) =>
  (await asOwner(owner, async (tx) => [...(await tx`select 1 from ${tx(table)} where id = ${id}`)])).length === 1;
const statusOf = async (id: string) => {
  const [row] = await asOwner(owner, async (tx) => [
    ...(await tx`select status, outcome_code from tool_approval where id = ${id}`),
  ]);
  return row;
};
const codeOf = async (response: Response) => ((await response.json()) as { code?: string }).code;

describe("do pedido à exclusão", () => {
  it.each([
    ["excluir_cliente", "customer", "customer.deleted", (t: WriteTarget) => [{ cliente_id: t.customerId }, t.customerId]],
    ["excluir_etiqueta", "tag", "tag.deleted", (t: WriteTarget) => [{ etiqueta_id: t.tagId }, t.tagId]],
    ["excluir_campo_adicional", "custom_field", "custom_field.deleted", (t: WriteTarget) => [{ campo_id: t.fieldId }, t.fieldId]],
  ] as const)("%s: o assistente pede, a pessoa aprova, e sai como pela tela", async (name, table, action, pick) => {
    const target = await newTarget();
    // A conversa do número dele, ligada ao cadastro.
    await asOwner(owner, (tx) => tx`update chat_contact set customer_id = ${target.customerId} where id = ${target.contactId}`);
    const [args, id] = pick(target) as [Record<string, unknown>, string];

    const asked = await use(claude, name, args);
    expect(asked).toMatchObject({ codigo: "aprovacao_pendente", onde_aprovar: expect.stringContaining("Aprovações") });
    expect(await exists(table, id)).toBe(true);
    const saved = (await rowsOf(claudeId)).at(-1);
    expect(saved).toMatchObject({ status: "pending", tool: name, target_type: table, target_id: id, via: "mcp", user_id: world.person.id });
    expect(JSON.stringify(saved)).not.toMatch(/Alvo/);
    expect(JSON.stringify(asked)).not.toContain(saved?.id);

    // Ler a lista, quantas vezes for, não consome nem exclui.
    const [item] = await itemsOf();
    expect(item).toMatchObject({
      id: saved?.id,
      appName: "Claude",
      record: { kind: "ready", label: expect.stringMatching(/^Alvo/), impact: expect.arrayContaining([expect.any(String)]) },
    });
    if (name === "excluir_cliente") expect(JSON.stringify(item?.record)).toContain("1 conversa de WhatsApp");
    expect(await pendingOf()).toBe(1);
    expect(await exists(table, id)).toBe(true);

    const approved = await decide(saved?.id as string);
    expect(approved.status, await approved.clone().text()).toBe(200);
    expect(await approved.json()).toEqual({ status: "executed" });
    expect(await exists(table, id)).toBe(false);
    expect(await statusOf(saved?.id as string)).toMatchObject({ status: "executed", outcome_code: null });

    const audited = await asOwner(owner, async (tx) => [
      ...(await tx`select action, via, via_id, actor_id, actor_type, metadata from audit_log
        where target_id = ${id} and action in (${action}, 'tool.approval_decided') order by created_at`),
    ]);
    const origin = { via: "mcp", via_id: claudeId, actor_id: world.person.id, actor_type: "user" };
    expect(audited).toHaveLength(2);
    expect(audited).toContainEqual(expect.objectContaining({ action, ...origin }));
    expect(audited).toContainEqual({
      action: "tool.approval_decided",
      ...origin,
      metadata: { tool: name, approvalId: saved?.id, decision: "approved" },
    });

    expect(await use(claude, name, args)).toMatchObject({ id, excluido: true });
    expect(await pendingOf()).toBe(0);
    expect((await decide(saved?.id as string)).status).toBe(409);
  });

  it("a mesma exclusão pela tela grava a mesma linha, sem origem", async () => {
    const { customerId } = await newTarget();
    expect((await call("DELETE", `/api/customers/${customerId}`, { cookie: world.person.cookie })).status).toBe(200);
    const audited = await asOwner(owner, async (tx) => [
      ...(await tx`select via, via_id, actor_id from audit_log where target_id = ${customerId} and action = 'customer.deleted'`),
    ]);
    expect(audited).toEqual([{ via: null, via_id: null, actor_id: world.person.id }]);
  });

  it("recusar: nada sai, fica na auditoria, e o assistente espera 10 minutos", async () => {
    const target = await newTarget();
    const id = await ask(target);
    expect(await (await decide(id, "refuse")).json()).toEqual({ status: "refused" });
    expect(await exists("customer", target.customerId)).toBe(true);
    expect((await decide(id)).status).toBe(409);
    const again = () => use(claude, "excluir_cliente", { cliente_id: target.customerId });
    expect((await again()).codigo).toBe("aprovacao_recusada");
    const [audit] = await asOwner(owner, async (tx) => [
      ...(await tx`select metadata, via_id from audit_log where target_id = ${target.customerId} and action = 'tool.approval_decided'`),
    ]);
    expect(audit).toMatchObject({ via_id: claudeId, metadata: { decision: "refused" } });

    await asOwner(owner, (tx) => tx`update tool_approval set decided_at = now() - interval '11 minutes' where id = ${id}`);
    expect((await again()).codigo).toBe("aprovacao_pendente");
    await decide((await rowsOf(claudeId)).at(-1)?.id as string, "refuse");
  });

  it("quatro cliques juntos: uma exclusão, uma linha", async () => {
    const target = await newTarget();
    const id = await ask(target);
    const results = await Promise.all(Array.from({ length: 4 }, () => decide(id)));
    expect(results.filter(({ status }) => status === 200)).toHaveLength(1);
    const audited = await asOwner(owner, async (tx) => [
      ...(await tx`select 1 from audit_log where target_id = ${target.customerId} and action = 'customer.deleted'`),
    ]);
    expect(audited).toHaveLength(1);
  });

  it("duas chamadas juntas: um pedido", async () => {
    const target = await newTarget();
    const before = (await rowsOf(claudeId)).length;
    const answers = await Promise.all(
      Array.from({ length: 4 }, () => use(claude, "excluir_cliente", { cliente_id: target.customerId })),
    );
    expect(answers.map(({ codigo }) => codigo)).toEqual(Array(4).fill("aprovacao_pendente"));
    const rows = await rowsOf(claudeId);
    expect(rows).toHaveLength(before + 1);
    await decide(rows.at(-1)?.id as string, "refuse");
  });
});

it("o assistente renomeia e pede: a pessoa ainda vê de quem é o registro", async () => {
  const target = await newTarget();
  const args = { id: target.customerId, nome: "Cliente Teste" };
  const { confirmacao } = await use(claude, "atualizar_cliente", args);
  expect((await use(claude, "atualizar_cliente", { ...args, confirmacao })).codigo).toBeUndefined();
  await ask(target);
  const [row] = await asOwner(owner, async (tx) => [
    ...(await tx`select phone_normalized from customer where id = ${target.customerId}`),
  ]);
  const [item] = await itemsOf();
  expect(item?.record).toMatchObject({
    label: "Cliente Teste",
    details: [`Telefone: ${formatPhoneForDisplay(row?.phone_normalized as string)}`, expect.stringContaining("Cadastrado em")],
  });
});

describe("quem não aprova", () => {
  it("nem o token, nem o principal, nem outra origem, nem sem sessão", async () => {
    const target = await newTarget();
    const id = await ask(target);
    const url = `${APPROVALS}/${id}/approve`;

    const bearer = { Authorization: `Bearer ${claude}`, "Content-Type": "application/json" };
    expect((await raw("POST", url, { headers: bearer })).status).toBe(401);
    expect((await raw("GET", APPROVALS, { headers: bearer })).status).toBe(401);
    expect((await call("POST", url)).status).toBe(401);
    expect((await decide(id, "approve", world.person.cookie, "https://claude.ai")).status).toBe(403);
    expect((await call("GET", url, { cookie: world.person.cookie })).status).toBe(404);

    // Mesmo com o cookie da pessoa junto, quem fala é o principal.
    for (const [method, path] of [["POST", url], ["POST", `${APPROVALS}/${id}/refuse`], ["GET", APPROVALS], ["GET", `${APPROVALS}/count`]] as const) {
      const response = await runAs(
        { via: "mcp", viaId: claudeId, budgetKey: claudeId, userId: world.person.id, scope: "tenant", tenantId: world.tenant.id },
        () => call(method, path, { cookie: world.person.cookie }),
      );
      expect(response.status, path).toBe(403);
      expect(await response.json()).toEqual(ASSISTANT_NOT_ALLOWED);
    }

    expect(await statusOf(id)).toMatchObject({ status: "pending" });
    expect(await exists("customer", target.customerId)).toBe(true);
    await decide(id, "refuse");
  });

  it("nem o owner aprova o pedido da conexão de outra pessoa, nem o vê", async () => {
    const { person } = await memberOf(owner, world.tenant.id, "admin");
    const mine = await open(person, world.tenant.id);
    const target = await newTarget();
    const id = await ask(target, mine.token, mine.connectionId);

    expect(await itemsOf()).toEqual([]);
    for (const decision of ["approve", "refuse"] as const) expect((await decide(id, decision)).status).toBe(404);
    expect(await exists("customer", target.customerId)).toBe(true);
    expect(await statusOf(id)).toMatchObject({ status: "pending" });
    expect((await decide(id, "approve", person.cookie)).status).toBe(200);
    expect(await exists("customer", target.customerId)).toBe(false);
  });

  it("a pessoa, com outra organização aberta, não decide", async () => {
    const { person } = await memberOf(owner, world.tenant.id, "admin");
    const mine = await open(person, world.tenant.id);
    const target = await newTarget();
    const id = await ask(target, mine.token, mine.connectionId);
    await createTenant(person, "Outra Aberta");
    const response = await decide(id, "approve", person.cookie);
    expect(response.status).toBe(404);
    expect(await exists("customer", target.customerId)).toBe(true);
  });

  it("nem o suporte personificando", async () => {
    const { person } = await memberOf(owner, world.tenant.id, "admin");
    const mine = await open(person, world.tenant.id);
    const target = await newTarget();
    const id = await ask(target, mine.token, mine.connectionId);
    const support = (await memberOf(owner, world.tenant.id)).person;
    await owner`update session set impersonated_by = ${support.id}, impersonation_expires_at = now() + interval '1 hour' where user_id = ${person.id}`;
    for (const decision of ["approve", "refuse"] as const) {
      expect((await decide(id, decision, person.cookie)).status).toBe(403);
    }
    expect(await statusOf(id)).toMatchObject({ status: "pending" });
    expect(await exists("customer", target.customerId)).toBe(true);
  });

  it("quem perdeu a permissão de excluir: a rota recusa no clique, e o pedido segue de pé", async () => {
    await createRole(world.person, "exclui", ["customer:read", "customer:delete", "assistant:connect"]);
    await createRole(world.person, "nao-exclui", ["customer:read", "assistant:connect"]);
    const { person } = await memberOf(owner, world.tenant.id, "exclui");
    const mine = await open(person, world.tenant.id);
    expect(await listedDeletes(mine.token)).toEqual(["excluir_cliente"]);
    const target = await newTarget();
    const id = await ask(target, mine.token, mine.connectionId);
    await owner`update member set role = 'nao-exclui' where user_id = ${person.id} and organization_id = ${world.tenant.id}`;
    expect(await listedDeletes(mine.token)).toEqual([]);
    expect((await decide(id, "approve", person.cookie)).status).toBe(403);
    expect(await exists("customer", target.customerId)).toBe(true);
    expect(await statusOf(id)).toMatchObject({ status: "failed", outcome_code: "sem_permissao" });
  });
});

describe("travas", () => {
  it("sem a trava na conexão, a exclusão não existe para o assistente", async () => {
    const { token } = await open(world.person, world.tenant.id, { app: CHATGPT, deleteEnabled: false });
    expect(await listedDeletes(token)).toEqual([]);
    const { customerId } = await newTarget();
    expect((await use(token, "excluir_cliente", { cliente_id: customerId })).codigo).toBe("desconhecida");
    expect(await listedDeletes(claude)).toEqual(DELETES);
  });

  it("a organização fecha a trava depois do pedido: some da tela e não é mais aprovado", async () => {
    const target = await newTarget();
    const id = await ask(target);
    await enableAssistants(owner, world.tenant.id, { ...OPEN, delete: false });
    try {
      expect(await listedDeletes(claude)).toEqual([]);
      expect(await itemsOf()).toEqual([]);
      expect(await pendingOf()).toBe(0);
      expect(await codeOf(await decide(id))).toBe("APPROVAL_UNAVAILABLE");
    } finally {
      await enableAssistants(owner, world.tenant.id, OPEN);
    }
    expect(await exists("customer", target.customerId)).toBe(true);
    expect((await decide(id, "refuse")).status).toBe(200);
  });

  it("somente leitura: a resposta é a da tela, e nada sai", async () => {
    const target = await newTarget();
    const id = await ask(target);
    const mode = (value: string) => owner`update organization set access_mode = ${value} where id = ${world.tenant.id}`;
    await mode("read_only");
    try {
      const response = await decide(id);
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(await codeOf(response)).toBe("TENANT_READ_ONLY");
    } finally {
      await mode("full");
    }
    expect(await exists("customer", target.customerId)).toBe(true);
  });

  it("até 5 esperando por conexão", async () => {
    const { person } = await memberOf(owner, world.tenant.id, "admin");
    const { token } = await open(person, world.tenant.id);
    const codes: (string | undefined)[] = [];
    for (let index = 0; index < 6; index += 1) {
      const { customerId } = await newTarget();
      codes.push((await use(token, "excluir_cliente", { cliente_id: customerId })).codigo);
    }
    expect(codes).toEqual([...Array(5).fill("aprovacao_pendente"), "pedidos_demais"]);
    expect(await pendingOf(person.cookie)).toBe(5);
  });
});

describe("o pedido que não vale mais", () => {
  it("o registro mudou na tela: a lista avisa, o clique não exclui, e dá para pedir de novo", async () => {
    const target = await newTarget();
    const id = await ask(target);
    const renamed = await call("PATCH", `/api/customers/${target.customerId}`, { cookie: world.person.cookie, body: { name: "Nome Novo" } });
    expect(renamed.status).toBe(200);
    expect((await itemsOf()).find((item) => item.id === id)?.record).toEqual({ kind: "changed" });
    expect(await codeOf(await decide(id))).toBe("APPROVAL_CHANGED");
    expect(await exists("customer", target.customerId)).toBe(true);
    const again = await ask(target);
    expect(again).not.toBe(id);
    expect((await decide(again)).status).toBe(200);
  });

  it("vencido: não aparece nem é aprovado", async () => {
    const target = await newTarget();
    const id = await ask(target);
    await asOwner(owner, (tx) => tx`update tool_approval set expires_at = now() - interval '1 second' where id = ${id}`);
    expect(await itemsOf()).toEqual([]);
    expect(await codeOf(await decide(id))).toBe("APPROVAL_UNAVAILABLE");
    expect(await exists("customer", target.customerId)).toBe(true);
    expect((await use(claude, "excluir_cliente", { cliente_id: target.customerId })).codigo).toBe("aprovacao_recusada");
  });
});

describe("o registro do pedido", () => {
  it("cada organização só vê o seu; fora do escopo, nada", async () => {
    const id = await ask(await newTarget());
    const other = await assistantWorld(owner, "Clínica Ao Lado");
    expect((await withTenant(world.tenant.id, (tx) => tx.select().from(toolApproval))).length).toBeGreaterThan(0);
    expect(await withTenant(other.tenant.id, (tx) => tx.select().from(toolApproval))).toEqual([]);
    expect(await getDb().select().from(toolApproval)).toEqual([]);
    // Sem FORCE, o dono da tabela leria tudo.
    expect(await owner`select 1 from tool_approval`).toHaveLength(0);
    await decide(id, "refuse");
  });

  it("revogar apaga os da conexão; a poda, os vencidos há mais de um dia", async () => {
    const { person } = await memberOf(owner, world.tenant.id, "admin");
    const mine = await open(person, world.tenant.id);
    await ask(await newTarget(), mine.token, mine.connectionId);
    const kept = (await rowsOf(claudeId)).length;
    const next = await open(person, world.tenant.id);
    expect(await rowsOf(mine.connectionId)).toHaveLength(0);
    expect(await rowsOf(claudeId)).toHaveLength(kept);

    const old = await ask(await newTarget(), next.token, next.connectionId);
    await asOwner(owner, (tx) => tx`update tool_approval set expires_at = now() - interval '25 hours' where id = ${old}`);
    const fresh = await ask(await newTarget(), next.token, next.connectionId);
    await pruneOldData();
    expect((await rowsOf(next.connectionId)).map(({ id }) => id)).toEqual([fresh]);
  });

  it("LGPD: a pessoa e a organização excluídas levam os seus", async () => {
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
    const detach = (column: "user_id" | "tenant_id", id: string) =>
      // Sem a conexão no meio: a revogação também apaga, e o que se prova aqui é a exclusão.
      asOwner(owner, (tx) => tx`update tool_approval set via_id = gen_random_uuid() where ${tx(column)} = ${id}`);
    const count = async (column: "user_id" | "tenant_id", id: string) =>
      (await asOwner(owner, async (tx) => [...(await tx`select 1 from tool_approval where ${tx(column)} = ${id}`)])).length;

    const { person } = await memberOf(owner, world.tenant.id, "admin");
    const mine = await open(person, world.tenant.id);
    await ask(await newTarget(), mine.token, mine.connectionId);
    await detach("user_id", person.id);
    expect(await count("user_id", person.id)).toBe(1);
    await erase("user", person.id);
    expect(await count("user_id", person.id)).toBe(0);

    const other = await assistantWorld(owner, "Clínica Que Vai");
    await enableAssistants(owner, other.tenant.id, OPEN);
    const scope = tenantScope(other.tenant.id);
    const theirs = await writeTarget(scope, other.tenant.id, (await seedCloudChannel(scope)).id);
    const { token, connectionId } = await open(other.person, other.tenant.id);
    await ask(theirs, token, connectionId);
    await detach("tenant_id", other.tenant.id);
    expect(await count("tenant_id", other.tenant.id)).toBe(1);
    await erase("tenant", other.tenant.id);
    expect(await count("tenant_id", other.tenant.id)).toBe(0);
  });
});
