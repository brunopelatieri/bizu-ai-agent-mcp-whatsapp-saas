import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { audit } from "@/lib/audit";
import { runAs, type ToolPrincipal } from "@/lib/auth/principal";
import { makePlatformUser } from "./billing-helpers";
import {
  asOwner,
  assistantWorld,
  CHATGPT,
  CLAUDE,
  connect,
  dropPlans,
  fakeTransport,
  type World,
} from "./mcp-helpers";
import { call, cleanUp, connectOwner, type TestUser } from "./tenant-helpers";

/** "Via assistente" na auditoria: a origem vem do principal e o nome, da conexão. */

type Item = {
  id: string;
  action: string;
  actorType: string;
  actorId: string | null;
  via: string | null;
  app: string | null;
  metadata: Record<string, unknown>;
};
type Page = { items: Item[]; total: number; apps: string[] };

let owner: postgres.Sql;
let world: World;
let other: World;
let support: TestUser;
let claudeId: string;
let chatgptId: string;
let otherId: string;

const principal = (who: World, connectionId: string): ToolPrincipal => ({
  via: "mcp",
  viaId: connectionId,
  budgetKey: connectionId,
  userId: who.person.id,
  scope: "tenant",
  tenantId: who.tenant.id,
});

/** Uma ação qualquer feita "por dentro" de uma conexão. */
const actAs = (who: World, connectionId: string, targetId: string, metadata = {}) =>
  runAs(principal(who, connectionId), () =>
    audit("customer.created", {
      actor: { id: who.person.id },
      tenantId: who.tenant.id,
      target: { type: "customer", id: targetId },
      metadata,
    }),
  );

async function page(path: string, cookie: string) {
  const response = await call("GET", path, { cookie });
  expect(response.status, await response.clone().text()).toBe(200);
  return (await response.json()) as Page;
}

beforeAll(async () => {
  owner = connectOwner();
  await fakeTransport();
  world = await assistantWorld(owner);
  other = await assistantWorld(owner, "Outra");
  support = await makePlatformUser(owner, "platform_support");
  claudeId = (await connect(CLAUDE, world.person.cookie, { tenantId: world.tenant.id }))
    .connectionId;
  chatgptId = (await connect(CHATGPT, world.person.cookie, { tenantId: world.tenant.id }))
    .connectionId;
  otherId = (await connect(CLAUDE, other.person.cookie, { tenantId: other.tenant.id }))
    .connectionId;

  // O nome no `metadata` é falso de propósito: a tela nunca pode lê-lo dali.
  await actAs(world, claudeId, "do-claude", { appName: "Falso" });
  await actAs(world, chatgptId, "do-chatgpt");
});

afterAll(async () => {
  await cleanUp(owner);
  await dropPlans(owner);
  await owner.end();
});

describe("origem gravada", () => {
  it("leva via e via_id do principal, e o ator segue a pessoa", async () => {
    const rows = await asOwner(owner, async (tx) => [
      ...(await tx<{ via: string; via_id: string; actor_type: string; actor_id: string }[]>`
        select via, via_id, actor_type, actor_id from audit_log
        where tenant_id = ${world.tenant.id} and target_id = 'do-claude'
      `),
    ]);
    expect(rows).toEqual([
      { via: "mcp", via_id: claudeId, actor_type: "user", actor_id: world.person.id },
    ]);
  });

  it("sem principal, as duas colunas ficam nulas", async () => {
    const [row] = await asOwner(owner, async (tx) => [
      ...(await tx<{ via: string | null; via_id: string | null }[]>`
        select via, via_id from audit_log
        where tenant_id = ${world.tenant.id} and action = 'mcp.connection_authorized' limit 1
      `),
    ]);
    expect(row).toEqual({ via: null, via_id: null });
  });

  it("o banco recusa via sem via_id e via desconhecida", async () => {
    const insert = (via: string | null, viaId: string | null) =>
      asOwner(
        owner,
        (tx) => tx`
          insert into audit_log (tenant_id, actor_type, action, via, via_id)
          values (${world.tenant.id}, 'user', 'customer.created', ${via}, ${viaId})
        `,
      );
    await expect(insert("mcp", null)).rejects.toThrow(/audit_log_via/);
    await expect(insert(null, "x")).rejects.toThrow(/audit_log_via/);
    await expect(insert("robo", "x")).rejects.toThrow(/audit_log_via/);
  });
});

describe("GET /api/audit", () => {
  it("devolve a origem e o nome do aplicativo, tirado da conexão", async () => {
    const { items, apps } = await page("/api/audit?action=customer.", world.person.cookie);
    const byTarget = items.map(({ via, app }) => [via, app]);
    expect(byTarget).toEqual([
      ["mcp", "ChatGPT"],
      ["mcp", "Claude"],
    ]);
    expect([...apps].sort()).toEqual(["ChatGPT", "Claude"]);
  });

  it("filtra por origem e por aplicativo", async () => {
    const all = await page("/api/audit?via=mcp", world.person.cookie);
    expect(all.total).toBe(2);
    expect(all.items.every((item) => item.via === "mcp")).toBe(true);

    const claude = await page("/api/audit?via=mcp&app=Claude", world.person.cookie);
    expect(claude.total).toBe(1);
    expect(claude.items.map((item) => item.app)).toEqual(["Claude"]);

    expect((await page("/api/audit?via=agent", world.person.cookie)).total).toBe(0);
    expect((await page("/api/audit?app=Inexistente", world.person.cookie)).total).toBe(0);
  });

  it("não alcança o nome da conexão de outra organização", async () => {
    // Linha forjada: origem apontando para a conexão alheia.
    await actAs(world, otherId, "alheia");
    const { items } = await page("/api/audit?action=customer.", world.person.cookie);
    const forged = items.find((item) => item.via === "mcp" && item.app === null);
    expect(forged).toBeDefined();
  });

  it("origem desconhecida na consulta: 400", async () => {
    const response = await call("GET", "/api/audit?via=robo", { cookie: world.person.cookie });
    expect(response.status).toBe(400);
  });
});

describe("GET /api/admin/audit", () => {
  it("o suporte vê a origem e filtra por aplicativo", async () => {
    const query = `/api/admin/audit?tenant=${world.tenant.id}&via=mcp&app=ChatGPT`;
    const { items, total } = await page(query, support.cookie);
    expect(total).toBe(1);
    expect(items.map(({ via, app }) => [via, app])).toEqual([["mcp", "ChatGPT"]]);
  });

  it("fora de `runAs` a origem vem da entrada; dentro, o principal vence", async () => {
    const entry = {
      actor: { id: world.person.id },
      tenantId: world.tenant.id,
      origin: { via: "mcp" as const, viaId: claudeId },
    };
    await audit("tool.write_executed", { ...entry, target: { type: "tool", id: "de-fora" } });
    await runAs(principal(world, chatgptId), () =>
      audit("tool.write_executed", { ...entry, target: { type: "tool", id: "de-dentro" } }),
    );

    const rows = await asOwner(owner, async (tx) => [
      ...(await tx<{ target_id: string; via: string; via_id: string }[]>`
        select target_id, via, via_id from audit_log
        where action = 'tool.write_executed' and tenant_id = ${world.tenant.id}
      `),
    ]);
    expect(new Map(rows.map((row) => [row.target_id, [row.via, row.via_id]]))).toEqual(
      new Map([
        ["de-fora", ["mcp", claudeId]],
        ["de-dentro", ["mcp", chatgptId]],
      ]),
    );
  });
});
