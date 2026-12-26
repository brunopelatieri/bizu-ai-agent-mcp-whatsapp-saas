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
  conversationId = (await seedConversation(scope, (await seedCloudChannel(scope)).id)).id;
});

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

const argsOf = (tool: DefinedTool) =>
  ARGS[tool.name]?.({ customer: customerId, conversation: conversationId }) ?? {};

/** O status de cada rota declarada, chamada pela pessoa como a tela chama. */
async function statuses(tool: DefinedTool, person: TestUser) {
  const results: number[] = [];
  for (const { method, path } of Object.values(tool.routes)) {
    // Toda ferramenta de hoje é consulta: a primeira de escrita ensina este teste a chamá-la.
    expect(method, tool.name).toBe("GET");
    const id = tool.set === "atendimento" ? conversationId : customerId;
    const response = await call("GET", path.replace(":id", id), { cookie: person.cookie });
    results.push(response.status);
  }
  return results;
}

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
  });

  it.each(ORIGINS)("%s: o que aparece responde; o que não aparece é recusado pela API, mesmo com o acesso inflado", async (via) => {
    const person = people.get(role) as TestUser;
    const permissions = permissionsOf(await loadRoleCatalog(tenantId), role);
    const listed = selectTools(TOOLS, accessWith(permissions));

    for (const tool of ofTenant()) {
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
});
