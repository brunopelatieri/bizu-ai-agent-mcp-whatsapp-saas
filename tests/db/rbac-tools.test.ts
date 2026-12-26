import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ToolPrincipal } from "@/lib/auth/principal";
import { allPermissions, permissionsOf, STATIC_ROLES } from "@/lib/auth/permissions";
import { setEmailProviderForTests } from "@/lib/email/send";
import { createMemoryProvider } from "@/lib/email/providers/memory";
import { loadRoleCatalog } from "@/lib/tenant/roles";
import { TOOLS } from "@/lib/tools/catalog";
import { runTool, selectTools } from "@/lib/tools/registry";
import { TOOL_SETS } from "@/lib/tools/sets";
import type { DefinedTool, ToolAccess } from "@/lib/tools/types";
import { seedCloudChannel, tenantScope } from "./channels-helpers";
import { seedConversation } from "./inbox-helpers";
import { uniquePhone } from "./phone-helpers";
import {
  addMember,
  call,
  cleanUp,
  connectOwner,
  createRole,
  createTenant,
  createUser,
  type TestUser,
} from "./tenant-helpers";
import { screenRequest, WRITE_ARGS, writeTarget } from "./tool-write-helpers";

/**
 * Cada ferramenta contra cada papel: ela aparece **se e só se** as rotas que declara respondem a essa
 * pessoa. É o que impede a permissão declarada de divergir da rota.
 */

/** Um papel por permissão que alguma ferramenta pede, e um que não tem nenhuma delas. */
const CUSTOM_ROLES: Record<string, string[]> = {
  "so-clientes": ["customer:read"],
  "so-cobranca": ["billing:read"],
  "so-auditoria": ["audit:read"],
  "so-numeros": ["channel:read"],
  "so-arquivos": ["file:read"],
  "so-atendimento": ["inbox:read"],
  "so-cria": ["customer:create"],
  "cria-e-le": ["customer:create", "customer:read"],
  "so-edita": ["customer:update"],
  "edita-e-le": ["customer:update", "customer:read"],
  "so-responde": ["inbox:reply"],
  "atende": ["inbox:read", "inbox:reply"],
  "atende-e-cadastra": ["inbox:read", "inbox:reply", "customer:create", "customer:read"],
  "atende-e-edita": ["inbox:read", "inbox:reply", "customer:update", "customer:read"],
  "distribui": ["inbox:read", "inbox:assign"],
  "so-exclui": ["customer:delete"],
  "exclui-e-le": ["customer:delete", "customer:read"],
  "etiquetas-e-le": ["tag:manage", "customer:read"],
  "campos-e-le": ["custom_field:manage", "customer:read"],
};
const ROLES = [...STATIC_ROLES, ...Object.keys(CUSTOM_ROLES)];

/** Argumentos que cada ferramenta com campo obrigatório precisa. */
const ARGS: Record<string, (ids: { customer: string; conversation: string }) => Record<string, unknown>> = {
  ler_cliente: ({ customer }) => ({ id: customer }),
  ler_conversa: ({ conversation }) => ({ id: conversation }),
  ler_mensagens: ({ conversation }) => ({ id: conversation }),
  listar_conversas_do_contato: ({ conversation }) => ({ id: conversation }),
};

let owner: postgres.Sql;
let tenantId: string;
let customerId: string;
/** Na fila, sem atendente: visível a todo papel com `inbox:read`. */
let conversationId: string;
let channelId: string;
const people = new Map<string, TestUser>();

beforeAll(async () => {
  setEmailProviderForTests(createMemoryProvider());
  owner = connectOwner();
  const boss = await createUser(owner);
  tenantId = (await createTenant(boss, "Clínica RBAC")).id;
  people.set("owner", boss);

  for (const [name, permissions] of Object.entries(CUSTOM_ROLES)) await createRole(boss, name, permissions);
  for (const role of ROLES.filter((name) => name !== "owner")) {
    const person = await createUser(owner);
    await addMember(owner, tenantId, person, role);
    people.set(role, person);
  }

  const created = await call("POST", "/api/customers", {
    cookie: boss.cookie,
    body: { name: "Cliente RBAC", phone: uniquePhone() },
  });
  expect(created.status).toBe(201);
  customerId = ((await created.json()) as { customer: { id: string } }).customer.id;
  const scope = tenantScope(tenantId);
  channelId = (await seedCloudChannel(scope)).id;
  conversationId = (await seedConversation(scope, channelId)).id;
}, 60_000);

afterAll(async () => {
  setEmailProviderForTests(undefined);
  await cleanUp(owner);
  await owner.end();
});

/** As origens que chamam ferramenta em nome de alguém da equipe: a rota responde igual a todas. */
const ORIGINS = ["mcp", "assistant"] as const;

const principalOf = (via: (typeof ORIGINS)[number], userId: string): ToolPrincipal => {
  const id = randomUUID();
  return { via, viaId: id, budgetKey: id, userId, scope: "tenant", tenantId };
};

const accessWith = (permissions: readonly string[]): ToolAccess => ({
  role: "",
  tenantName: "",
  permissions,
  locks: { write: true, configure: true, delete: true },
  sets: TOOL_SETS,
});

/**
 * As ferramentas de organização do núcleo. As da base de conhecimento são de módulo opcional e pedem um
 * modelo de vetores: papel, permissão e isolamento delas ficam em `knowledge-isolation.test.ts`.
 */
const ofTenant = () =>
  TOOLS.filter(({ scope, set }) => scope === "tenant" && set !== "conhecimento");

const isRead = (tool: DefinedTool) => tool.category === "read";
const argsOf = (tool: DefinedTool) =>
  ARGS[tool.name]?.({ customer: customerId, conversation: conversationId }) ?? {};
const newTarget = () => writeTarget(tenantScope(tenantId), tenantId, channelId);
const bossId = () => (people.get("owner") as TestUser).id;

/** O status de cada rota declarada, chamada pela pessoa como a tela chama. */
async function statuses(tool: DefinedTool, person: TestUser) {
  const results: number[] = [];
  const target = isRead(tool) ? null : await newTarget();
  // Na exclusão, também a rota que a pessoa executa ao aprovar: quem não pode excluir não pede.
  const routes = [...Object.values(tool.routes), ...(tool.approval ? [tool.approval.route] : [])];
  for (const { method, path } of routes) {
    if (target) {
      const { url, body } = screenRequest(tool, { method, path }, target, bossId());
      const response = await call(method, url, { cookie: person.cookie, body });
      results.push(response.status === 201 ? 200 : response.status);
      continue;
    }
    expect(method, tool.name).toBe("GET");
    const id = tool.set === "atendimento" ? conversationId : customerId;
    const response = await call("GET", path.replace(":id", id), { cookie: person.cookie });
    results.push(response.status);
  }
  return results;
}

/** Pede e, se a ferramenta pedir, confirma: como o aplicativo faz depois do "sim" da pessoa. */
async function writeAs(tool: DefinedTool, person: TestUser, via: (typeof ORIGINS)[number]) {
  const args = (WRITE_ARGS[tool.name] as (typeof WRITE_ARGS)[string])(await newTarget(), bossId());
  const env = { principal: principalOf(via, person.id), access: accessWith(allPermissions) };
  const first = await runTool(tool, args, env);
  if (first.kind === "ok" || first.code !== "confirmacao_pendente") return first;
  return runTool(tool, { ...args, confirmacao: first.content.confirmacao }, env);
}

it("toda ferramenta de escrita da organização está neste teste", () => {
  expect(ofTenant().filter((tool) => !isRead(tool)).map(({ name }) => name).sort()).toEqual(
    Object.keys(WRITE_ARGS).sort(),
  );
});

describe.each(ROLES)("papel %s", (role) => {
  it("cada ferramenta aparece se e só se as rotas dela respondem", async () => {
    const person = people.get(role) as TestUser;
    const permissions = permissionsOf(await loadRoleCatalog(tenantId), role);
    const listed = selectTools(TOOLS, accessWith(permissions));

    for (const tool of ofTenant()) {
      const answered = await statuses(tool, person);
      expect(answered, tool.name).toEqual(
        listed.includes(tool) ? answered.map(() => 200) : expect.arrayContaining([403]),
      );
    }
  }, 60_000);

  it.each(ORIGINS)("%s: o que aparece responde; o que não aparece é recusado pela API, mesmo com o acesso inflado", async (via) => {
    const person = people.get(role) as TestUser;
    const permissions = permissionsOf(await loadRoleCatalog(tenantId), role);
    const listed = selectTools(TOOLS, accessWith(permissions));

    for (const tool of ofTenant().filter(isRead)) {
      // `allPermissions`: como se o adaptador mentisse. Quem decide continua sendo a rota.
      const outcome = await runTool(tool, argsOf(tool), {
        principal: principalOf(via, person.id),
        access: accessWith(allPermissions),
      });
      expect(outcome, tool.name).toMatchObject(
        listed.includes(tool) ? { kind: "ok" } : { kind: "refused", code: "sem_permissao" },
      );
    }
  });

  it("mcp: a escrita que aparece é feita; a que não aparece é recusada pela API", async () => {
    const person = people.get(role) as TestUser;
    const permissions = permissionsOf(await loadRoleCatalog(tenantId), role);
    const listed = selectTools(TOOLS, accessWith(permissions));
    // Quem atende sem `customer:read` recebe da rota a lista de candidatos vazia, não um 403: não há a quem ligar.
    const hidesCustomers = (tool: DefinedTool) =>
      tool.name === "vincular_contato_a_cliente" &&
      permissions.includes("inbox:read") &&
      permissions.includes("inbox:reply") &&
      !permissions.includes("customer:read");

    for (const tool of ofTenant().filter((item) => !isRead(item))) {
      // `criar_cliente` só lê as definições (`customer:read`) quando recebe campo adicional: sem ele, a API deixa.
      const allowed = listed.includes(tool) || (tool.name === "criar_cliente" && role === "so-cria");
      const outcome = await writeAs(tool, person, "mcp");
      expect(outcome, `${tool.name}: ${JSON.stringify(outcome)}`).toMatchObject(
        tool.category === "delete"
          ? // Sem a permissão de excluir, mas lendo o registro, o pedido nasceria (com o acesso inflado): quem recusa é a rota, no clique.
            { kind: "refused", code: permissions.includes("customer:read") ? "aprovacao_pendente" : "sem_permissao" }
          : allowed
          ? { kind: "ok" }
          : hidesCustomers(tool)
            ? { kind: "error", code: "nao_encontrado" }
            : { kind: "refused", code: "sem_permissao" },
      );
    }
  }, 60_000);
});

it("chat: nenhuma escrita sai da chamada do modelo, nem do proprietário, que pode tudo na tela", async () => {
  const outcomes: Record<string, string> = {};
  for (const tool of ofTenant().filter((item) => !isRead(item))) {
    const args = (WRITE_ARGS[tool.name] as (typeof WRITE_ARGS)[string])(await newTarget(), bossId());
    const env = { principal: principalOf("assistant", bossId()), access: accessWith(allPermissions) };
    const asked = await runTool(tool, args, env);
    outcomes[tool.name] = asked.kind === "ok" ? "ok" : asked.code;
    // O id do pedido não é código: o modelo não consegue confirmar com ele.
    const id = asked.kind === "ok" ? "" : asked.content.confirmacao_id;
    expect((await runTool(tool, { ...args, confirmacao: id }, env)).kind, tool.name).not.toBe("ok");
  }
  expect(outcomes).toEqual(
    Object.fromEntries(
      // O pedido de exclusão no chat é da fase AC5: até lá falha fechado, sem cartão.
      Object.keys(WRITE_ARGS).map((name) => [name, name.startsWith("excluir_") ? "erro_interno" : "confirmacao_pendente"]),
    ),
  );
});
