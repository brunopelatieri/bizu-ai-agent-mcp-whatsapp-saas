import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getDb } from "@/db";
import { withPlatformData, withTenant } from "@/db/rls";
import { toolCall } from "@/db/schema";
import { pruneOldData } from "@/jobs/maintenance";
import type { ToolPrincipal } from "@/lib/auth/principal";
import { allPermissions } from "@/lib/auth/permissions";
import { setEmailProviderForTests } from "@/lib/email/send";
import { createMemoryProvider } from "@/lib/email/providers/memory";
import { resetEnvForTests } from "@/lib/env";
import { executeDeletion } from "@/lib/lgpd/deletion";
import { TOOLS } from "@/lib/tools/catalog";
import { recordToolCall } from "@/lib/tools/call-store";
import { runTool } from "@/lib/tools/registry";
import { TOOL_SETS } from "@/lib/tools/sets";
import type { DefinedTool, ToolAccess } from "@/lib/tools/types";
import { asPlatform } from "./billing-helpers";
import {
  addMember,
  cleanUp,
  connectOwner,
  createRole,
  createTenant,
  createUser,
  type TestUser,
} from "./tenant-helpers";
import { WRITE_ARGS, type WriteTarget } from "./tool-write-helpers";

/** `tool_call` (RLS, retenção, LGPD) e o núcleo inteiro contra a API e o banco de verdade, sem o MCP. */

let owner: postgres.Sql;
let boss: TestUser;
let tenantA: string;
let tenantB: string;

beforeAll(async () => {
  setEmailProviderForTests(createMemoryProvider());
  owner = connectOwner();
  boss = await createUser(owner);
  tenantA = (await createTenant(boss, "Clínica A")).id;
  tenantB = (await createTenant(await createUser(owner), "Clínica B")).id;
});

afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
});

afterAll(async () => {
  setEmailProviderForTests(undefined);
  await cleanUp(owner);
  await owner.end();
});

const principalOf = (userId: string, tenantId: string): ToolPrincipal => {
  const id = randomUUID();
  return { via: "assistant", viaId: id, budgetKey: id, userId, scope: "tenant", tenantId };
};

const accessOf = (changes: Partial<ToolAccess> = {}): ToolAccess => ({
  role: "owner",
  tenantName: "",
  permissions: ["customer:read", "channel:read", "billing:read"],
  locks: { write: false, configure: false, delete: false },
  sets: ["basico"],
  ...changes,
});

// A base de conhecimento é de módulo opcional: os casos dela ficam em `knowledge-isolation.test.ts`.
const NUCLEO = TOOLS.filter(({ set }) => set !== "conhecimento");

const toolNamed = (name: string) => TOOLS.find((tool) => tool.name === name) as DefinedTool;
const run = (name: string, principal: ToolPrincipal, access = accessOf(), args = {}) =>
  runTool(toolNamed(name), args, { principal, access });

/** As que pedem `id`: sem um, a entrada é recusada antes de a API decidir. */
const NEEDS_ID = ["ler_cliente", "ler_conversa", "ler_mensagens", "listar_conversas_do_contato"];

const NOTHING: WriteTarget = {
  customerId: randomUUID(),
  tagId: randomUUID(),
  fieldId: randomUUID(),
  fieldKey: "campo",
  conversationId: randomUUID(),
  contactId: randomUUID(),
  messageId: randomUUID(),
  strangerConversationId: randomUUID(),
  strangerId: randomUUID(),
};

/** Toda ferramenta da organização, com o acesso todo aberto: quem recusa é a API. Pelo MCP, para a escrita sair. */
const refusedBy = (name: string, principal: ToolPrincipal) =>
  run(
    name,
    { ...principal, via: "mcp" },
    accessOf({
      sets: TOOL_SETS,
      permissions: allPermissions,
      locks: { write: true, configure: true, delete: true },
    }),
    WRITE_ARGS[name]?.(NOTHING, randomUUID()) ?? (NEEDS_ID.includes(name) ? { id: randomUUID() } : {}),
  );
const ofTenant = () => NUCLEO.filter(({ scope }) => scope === "tenant");

const record = (principal: ToolPrincipal) =>
  recordToolCall({
    principal,
    tool: "listar_equipe",
    category: "read",
    outcome: "ok",
    code: null,
    durationMs: 1,
  });

const rowsOf = (viaId: string) =>
  asPlatform(owner, async (tx) => [...(await tx`select * from tool_call where via_id = ${viaId}`)]);

describe("RLS", () => {
  it("cada organização só vê a sua; fora do escopo, nada", async () => {
    const [a, b] = [principalOf(boss.id, tenantA), principalOf(boss.id, tenantB)];
    const platform: ToolPrincipal = { ...principalOf(boss.id, tenantA), scope: "platform", tenantId: null };
    await record(a);
    await record(b);
    await record(platform);

    const mine = [a.viaId, b.viaId, platform.viaId];
    const seen = (rows: { viaId: string }[]) =>
      rows.map(({ viaId }) => viaId).filter((id) => mine.includes(id));
    expect(seen(await withTenant(tenantA, (tx) => tx.select().from(toolCall)))).toEqual([a.viaId]);
    expect(seen(await withTenant(tenantB, (tx) => tx.select().from(toolCall)))).toEqual([b.viaId]);
    expect(seen(await withPlatformData((tx) => tx.select().from(toolCall)))).toEqual([platform.viaId]);
    expect(await getDb().select().from(toolCall)).toEqual([]);
    // Sem FORCE, o dono da tabela leria tudo.
    expect(await owner`select 1 from tool_call`).toHaveLength(0);
  });

  it("não grava na organização de outra", async () => {
    const values = {
      tenantId: tenantB,
      via: "mcp" as const,
      viaId: randomUUID(),
      tool: "x",
      category: "read" as const,
      outcome: "ok" as const,
      durationMs: 1,
    };
    await expect(withTenant(tenantA, (tx) => tx.insert(toolCall).values(values))).rejects.toThrow();
  });
});

describe("runTool contra a API de verdade", () => {
  it("as seis do básico respondem, e cada uma deixa uma linha sem conteúdo", async () => {
    for (const { name } of TOOLS.filter(({ set }) => set === "basico")) {
      const principal = principalOf(boss.id, tenantA);
      const outcome = await run(name, principal);
      expect(outcome, name).toMatchObject({ kind: "ok" });
      const [row, ...rest] = await rowsOf(principal.viaId);
      expect(rest).toHaveLength(0);
      expect(row).toMatchObject({
        tenant_id: tenantA,
        user_id: boss.id,
        portal_user_id: null,
        tool: name,
        outcome: "ok",
        code: null,
        run_id: null,
      });
      expect(JSON.stringify(row)).not.toMatch(/Clínica|@/);
    }
  });

  it("a permissão que vale é a da API: o acesso dito pelo adaptador não a abre", async () => {
    await createRole(boss, "leitor", ["customer:read"]);
    const person = await createUser(owner);
    await addMember(owner, tenantA, person, "leitor");

    const principal = principalOf(person.id, tenantA);
    expect(await run("listar_etiquetas", principal)).toEqual({ kind: "ok", data: expect.anything() });
    expect(await run("listar_numeros_de_whatsapp", principal)).toMatchObject({
      kind: "refused",
      code: "sem_permissao",
    });
    const plan = await run("ler_plano_e_uso", principal);
    expect(plan).toMatchObject({ kind: "ok" });
    expect(Object.keys((plan as { data: object }).data)).not.toContain("limites");
  });

  it("quem não é da organização não recebe nada dela, em nenhuma ferramenta", async () => {
    const stranger = await createUser(owner);
    await createTenant(stranger, "Clínica C");
    for (const { name } of ofTenant()) {
      const outcome = await refusedBy(name, principalOf(stranger.id, tenantA));
      expect(outcome, name).toMatchObject({ kind: "refused" });
      expect(JSON.stringify(outcome)).not.toContain("Clínica");
    }
  });

  it("organização suspensa: recusa em todas", async () => {
    const person = await createUser(owner);
    const { id } = await createTenant(person, "Clínica S");
    await asPlatform(owner, (tx) => tx`update organization set status = 'suspended' where id = ${id}`);
    for (const { name } of ofTenant()) {
      expect(await refusedBy(name, principalOf(person.id, id)), name).toMatchObject({
        kind: "refused",
        code: "organizacao_bloqueada",
      });
    }
  });

  it("não troca nem grava a organização aberta na sessão da pessoa", async () => {
    await addMember(owner, tenantB, boss, "member");
    const sessions = () =>
      owner`select id, active_organization_id, updated_at from session where user_id = ${boss.id} order by id`;
    const before = await sessions();
    for (const id of [tenantA, tenantB]) {
      expect(await run("contexto_da_conexao", principalOf(boss.id, id))).toMatchObject({ kind: "ok" });
    }
    expect(await sessions()).toEqual(before);
  });
});

describe("retenção e LGPD", () => {
  it("a poda apaga o que passou do prazo, e só isso", async () => {
    const [old, recent] = [principalOf(boss.id, tenantA), principalOf(boss.id, tenantA)];
    await record(old);
    await record(recent);
    await asPlatform(
      owner,
      (tx) => tx`update tool_call set created_at = now() - interval '40 days' where via_id = ${old.viaId}`,
    );
    await pruneOldData();
    expect(await rowsOf(old.viaId)).toHaveLength(1);

    vi.stubEnv("TOOL_CALL_RETENTION_DAYS", "30");
    resetEnvForTests();
    await pruneOldData();
    expect(await rowsOf(old.viaId)).toHaveLength(0);
    expect(await rowsOf(recent.viaId)).toHaveLength(1);
  });

  async function erase(type: "user" | "tenant", id: string) {
    const [row] = await asPlatform(
      owner,
      (tx) => tx<{ id: string }[]>`
        insert into deletion_request (subject_type, subject_id, tenant_id, requested_by, status, scheduled_for)
        values (${type}, ${id}, ${type === "tenant" ? id : null}, ${id}, 'pending', now() - interval '1 day')
        returning id
      `,
    );
    await executeDeletion(row?.id as string);
  }

  it("pessoa excluída: a linha fica, sem apontar para ela", async () => {
    const person = await createUser(owner);
    await addMember(owner, tenantA, person, "member");
    const [theirs, mine] = [principalOf(person.id, tenantA), principalOf(boss.id, tenantA)];
    await record(theirs);
    await record(mine);
    await erase("user", person.id);
    expect(await rowsOf(theirs.viaId)).toMatchObject([{ user_id: null, tenant_id: tenantA }]);
    expect(await rowsOf(mine.viaId)).toMatchObject([{ user_id: boss.id }]);
  });

  it("organização excluída: as linhas dela somem, as das outras ficam", async () => {
    const person = await createUser(owner);
    const { id } = await createTenant(person, "Clínica E");
    const [gone, kept] = [principalOf(person.id, id), principalOf(boss.id, tenantA)];
    await record(gone);
    await record(kept);
    await erase("tenant", id);
    expect(await rowsOf(gone.viaId)).toHaveLength(0);
    expect(await rowsOf(kept.viaId)).toHaveLength(1);
  });
});
