import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withPlatformScope } from "@/db/rls";
import { pruneOldData } from "@/jobs/maintenance";
import { createMemoryProvider } from "@/lib/email/providers/memory";
import { setEmailProviderForTests } from "@/lib/email/send";
import { eraseAiData, exportAiData } from "@/lib/lgpd/ai-data";
import { executeDeletion } from "@/lib/lgpd/deletion";
import { buildExportFiles } from "@/lib/lgpd/export";
import { overrideEnv, removeTenants, tenantWithLimit } from "./ai-helpers";
import { asPlatform } from "./billing-helpers";
import { createTenantRow } from "./channels-helpers";
import { phoneRow } from "./phone-helpers";
import { cleanUpPortal, createCustomer } from "./portal-helpers";
import { addMember, call, connectOwner, createUser, type TestUser } from "./tenant-helpers";

/**
 * As conversas na LGPD, com o módulo **desligado** em todo o arquivo: poda, exportação e exclusão são do
 * núcleo e não dependem dele (C32).
 */

let owner: postgres.Sql;
let tenantA: string;
let tenantB: string;
let restoreEnv = () => {};
const people: string[] = [];

const person = async (...tenants: string[]) => {
  const user = await createUser(owner);
  people.push(user.id);
  for (const id of tenants) await addMember(owner, id, user, "member");
  return user;
};

type Who = { tenantId: string | null; userId?: string; portalUserId?: string; customerId?: string };

/** Uma conversa com duas mensagens, o aceite e uma linha de uso. */
async function conversation(who: Who, text = "texto particular", daysAgo = 0) {
  const id = randomUUID();
  const scope = who.tenantId === null ? "platform" : who.userId ? "tenant" : "portal";
  const { tenantId, userId = null, portalUserId = null, customerId = null } = who;
  await asPlatform(owner, async (tx) => {
    await tx`
      insert into ai_thread (id, scope, tenant_id, user_id, portal_user_id, customer_id, title, last_message_at)
      values (${id}, ${scope}, ${tenantId}, ${userId}, ${portalUserId}, ${customerId}, ${text},
              now() - ${daysAgo} * interval '1 day')
    `;
    await tx`
      insert into ai_message (thread_id, tenant_id, seq, role, text, parts) values
        (${id}, ${tenantId}, 1, 'user', ${text}, '[]'),
        (${id}, ${tenantId}, 2, 'assistant', 'resposta',
         '[{"type":"tool-listar_clientes","output":{"nome":"RESULTADO-DE-TERCEIRO"}}]')
    `;
    await tx`
      insert into ai_notice_acceptance (scope, tenant_id, user_id, portal_user_id, version)
      values (${scope}, ${tenantId}, ${userId}, ${portalUserId}, 'v1') on conflict do nothing
    `;
    await tx`
      insert into ai_usage (tenant_id, user_id, portal_user_id, customer_id, purpose, surface, thread_id,
                            provider, model_id, key_origin, cost_micro_usd, outcome)
      values (${tenantId}, ${userId}, ${portalUserId}, ${customerId}, 'chat',
              ${scope === "portal" ? "portal" : scope === "platform" ? "admin" : "app"}, ${id},
              'fake', 'test-ia/lgpd', 'platform', 1, 'ok')
    `;
  });
  return id;
}

const exists = async (id: string) => {
  const [row] = await asPlatform(
    owner,
    (tx) => tx<{ threads: number; messages: number }[]>`
      select (select count(*)::int from ai_thread where id = ${id}) as threads,
             (select count(*)::int from ai_message where thread_id = ${id}) as messages
    `,
  );
  if (row?.threads === 0) expect(row.messages).toBe(0);
  return row?.threads === 1;
};

const usageOf = async (threadId: string) =>
  (
    await asPlatform(
      owner,
      (tx) =>
        tx`select user_id, portal_user_id, customer_id from ai_usage where thread_id = ${threadId}`,
    )
  )[0];

const notices = async (column: "user_id" | "portal_user_id", id: string) =>
  (await asPlatform(owner, (tx) => tx`select id from ai_notice_acceptance where ${tx(column)} = ${id}`)).length;

async function portalUser(): Promise<string> {
  const ph = phoneRow();
  const [row] = await owner<{ id: string }[]>`
    insert into portal_user (name, email, phone, phone_normalized, phone_key)
    values ('Cliente', ${`${randomUUID()}@portal-ia.bizu.local`}, ${ph.phone}, ${ph.phoneNormalized}, ${ph.phoneKey})
    returning id
  `;
  return row?.id as string;
}

/** Cria o pedido já vencido e o executa, como o job `lgpd.delete`. */
async function eraseSubject(type: "user" | "portal_user" | "tenant", id: string) {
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

beforeAll(async () => {
  setEmailProviderForTests(createMemoryProvider());
  owner = connectOwner();
  restoreEnv = overrideEnv({ AI_CHAT_ENABLED: false });
  tenantA = await createTenantRow(owner, "ia-lgpd-a");
  tenantB = await createTenantRow(owner, "ia-lgpd-b");
  await tenantWithLimit(owner, tenantA, 10);
  await tenantWithLimit(owner, tenantB, 10);
}, 60_000);

afterAll(async () => {
  restoreEnv();
  setEmailProviderForTests(undefined);
  const subjects = [...people, tenantA, tenantB];
  await asPlatform(owner, async (tx) => {
    await tx`delete from ai_usage where model_id = 'test-ia/lgpd'`;
    await tx`delete from deletion_request where subject_id in ${tx(subjects)}`;
  });
  await removeTenants(owner, [tenantA, tenantB]);
  await cleanUpPortal(owner);
  await asPlatform(owner, async (tx) => {
    await tx`delete from portal_user where email like '%@portal-ia.bizu.local'`;
    await tx`delete from audit_log where actor_id in ${tx(people)}`;
    await tx`delete from consent_log where subject_id in ${tx(people)}`;
    await tx`delete from "user" where id in ${tx(people)}`;
  });
  await owner.end();
});

describe("exclusão", () => {
  it("quem ligou o assistente do /admin sai do aceite; a versão, a data e o estado ficam", async () => {
    const [before] = await owner`select value, updated_by from platform_setting where key = 'ai_chat'`;
    const [mine, theirs] = [await person(), await person()];
    const write = (id: string) => {
      const value = { adminEnabled: true, termsVersion: "v1", acceptedBy: id, acceptedAt: "2026-12-26" };
      return owner`
        insert into platform_setting (key, value, updated_by) values ('ai_chat', ${owner.json(value)}, ${id})
        on conflict (key) do update set value = excluded.value, updated_by = excluded.updated_by
      `;
    };
    const read = async () =>
      (await owner`select value, updated_by from platform_setting where key = 'ai_chat'`)[0];
    try {
      await write(theirs.id);
      await withPlatformScope("teste", (tx) => eraseAiData(tx, { userId: mine.id }));
      expect(await read()).toMatchObject({ value: { acceptedBy: theirs.id }, updated_by: theirs.id });

      await write(mine.id);
      await withPlatformScope("teste", (tx) => eraseAiData(tx, { userId: mine.id }));
      expect(await read()).toEqual({
        value: { adminEnabled: true, termsVersion: "v1", acceptedBy: null, acceptedAt: "2026-12-26" },
        updated_by: null,
      });
    } finally {
      await owner`delete from platform_setting where key = 'ai_chat'`;
      if (before) {
        await owner`insert into platform_setting (key, value, updated_by)
          values ('ai_chat', ${owner.json(before.value)}, ${before.updated_by})`;
      }
    }
  });

  it("remover da equipe apaga as conversas da pessoa naquela organização, e só nela", async () => {
    const boss = await person();
    await addMember(owner, tenantA, boss, "owner");
    const user = await person(tenantA, tenantB);
    const colleague = await conversation({ tenantId: tenantA, userId: boss.id });
    const here = await conversation({ tenantId: tenantA, userId: user.id });
    const there = await conversation({ tenantId: tenantB, userId: user.id });

    const [member] = await owner<{ id: string }[]>`
      select id from member where user_id = ${user.id} and organization_id = ${tenantA}
    `;
    const removed = await call("DELETE", `/api/team/members/${member?.id}`, { cookie: boss.cookie });
    expect(removed.status).toBe(200);

    expect([await exists(here), await exists(there), await exists(colleague)]).toEqual([false, true, true]);
    expect(await usageOf(here)).toMatchObject({ user_id: user.id });
  });

  it("excluir a conta apaga as conversas em todo lugar e o aceite; o uso fica sem a pessoa", async () => {
    const user = await person(tenantA, tenantB);
    const other = await person(tenantA);
    const mine = [
      await conversation({ tenantId: tenantA, userId: user.id }),
      await conversation({ tenantId: tenantB, userId: user.id }),
      await conversation({ tenantId: null, userId: user.id }),
    ];
    const theirs = await conversation({ tenantId: tenantA, userId: other.id });

    await eraseSubject("user", user.id);

    for (const id of mine) {
      expect(await exists(id)).toBe(false);
      expect(await usageOf(id)).toMatchObject({ user_id: null });
    }
    expect(await notices("user_id", user.id)).toBe(0);
    expect(await exists(theirs)).toBe(true);
    expect(await usageOf(theirs)).toMatchObject({ user_id: other.id });
    expect(await notices("user_id", other.id)).toBe(1);
  });

  it("excluir o cliente apaga as conversas dele naquela organização; a mesma conta em outra fica", async () => {
    const boss: TestUser = await person();
    await addMember(owner, tenantA, boss, "owner");
    const portalUserId = await portalUser();
    const customerA = (await createCustomer(boss)).id;
    await call("POST", "/api/tenant/active", { cookie: boss.cookie, body: { tenantId: tenantA } });
    await addMember(owner, tenantB, boss, "owner");
    const customerB = (await createCustomer(boss)).id;
    const a = await conversation({ tenantId: tenantA, portalUserId, customerId: customerA });
    const b = await conversation({ tenantId: tenantB, portalUserId, customerId: customerB });

    await call("POST", "/api/tenant/active", { cookie: boss.cookie, body: { tenantId: tenantA } });
    const removed = await call("DELETE", `/api/customers/${customerA}`, { cookie: boss.cookie });
    expect(removed.status).toBeLessThan(300);
    expect([await exists(a), await exists(b)]).toEqual([false, true]);
    expect(await usageOf(a)).toMatchObject({ customer_id: null, portal_user_id: null });
    expect(await usageOf(b)).toMatchObject({ customer_id: customerB });

    // A conta do portal: agora sai de todas.
    await eraseSubject("portal_user", portalUserId);
    expect(await exists(b)).toBe(false);
    expect(await notices("portal_user_id", portalUserId)).toBe(0);
  });

  it("excluir a organização apaga conversa, aceite, configuração, uso e cota; a outra fica inteira", async () => {
    const gone = await createTenantRow(owner, "ia-lgpd-c");
    const user = await person(gone, tenantB);
    await conversation({ tenantId: gone, userId: user.id });
    const kept = await conversation({ tenantId: tenantB, userId: user.id });
    await asPlatform(owner, async (tx) => {
      await tx`insert into ai_tenant_setting (tenant_id, instructions) values (${gone}, 'texto')`;
      await tx`insert into ai_usage_month (tenant_id, period, messages) values (${gone}, '2026-12', 3)`;
      await tx`insert into ai_provider_key (tenant_id, provider, encrypted_secret, key_version, last4)
               values (${gone}, 'fake', 'cifra', 1, 'ABCD')`;
    });

    await eraseSubject("tenant", gone);

    for (const table of [
      "ai_thread",
      "ai_message",
      "ai_notice_acceptance",
      "ai_tenant_setting",
      "ai_provider_key",
      "ai_usage",
      "ai_usage_month",
    ]) {
      const rows = await asPlatform(
        owner,
        (tx) => tx`select 1 from ${tx(table)} where tenant_id = ${gone}`,
      );
      expect(rows, table).toHaveLength(0);
    }
    expect(await exists(kept)).toBe(true);
    await asPlatform(owner, async (tx) => {
      await tx`delete from deletion_request where subject_id = ${gone}`;
      await tx`delete from organization where id = ${gone}`;
    });
  });

  it("sem dono, nada é apagado", async () => {
    const user = await person(tenantA);
    const id = await conversation({ tenantId: tenantA, userId: user.id });
    await withPlatformScope("teste", (tx) => eraseAiData(tx, { userId: randomUUID() }));
    expect(await exists(id)).toBe(true);
  });
});

describe("exportação", () => {
  it("leva as conversas da pessoa e o nome das ferramentas, sem o que elas devolveram nem as dos outros", async () => {
    const user = await person(tenantA);
    const other = await person(tenantA);
    await conversation({ tenantId: tenantA, userId: user.id }, "minha pergunta");
    await conversation({ tenantId: tenantA, userId: other.id }, "pergunta alheia");

    const files = await buildExportFiles({ type: "user", id: user.id });
    const data = files.find(({ name }) => name === "conversas-com-o-assistente.json")?.data.toString();
    expect(JSON.parse(data ?? "")).toMatchObject({
      truncated: false,
      conversations: [
        {
          titulo: "minha pergunta",
          mensagens: [
            { autor: "pessoa", texto: "minha pergunta", ferramentas: [] },
            { autor: "assistente", texto: "resposta", ferramentas: ["listar_clientes"] },
          ],
        },
      ],
    });
    expect(data).not.toMatch(/alheia|RESULTADO-DE-TERCEIRO/);
  });

  it("acima do teto, ficam as mais novas e o arquivo avisa", async () => {
    const user = await person(tenantA);
    await conversation({ tenantId: tenantA, userId: user.id });
    const result = await withPlatformScope("teste", (tx) => exportAiData(tx, { userId: user.id }, 1));
    expect(result.truncated).toBe(true);
    expect(result.conversations[0]?.mensagens).toHaveLength(1);
  });
});

describe("retenção", () => {
  it("apaga a conversa parada além do prazo; prazo 0 desliga", async () => {
    const user = await person(tenantA);
    const old = await conversation({ tenantId: tenantA, userId: user.id }, "velha", 181);
    const recent = await conversation({ tenantId: tenantA, userId: user.id }, "nova", 179);

    const restore = overrideEnv({ AI_THREAD_RETENTION_DAYS: 0 });
    expect((await pruneOldData()).aiThreads).toBe(0);
    restore();
    expect(await exists(old)).toBe(true);

    expect((await pruneOldData()).aiThreads).toBeGreaterThanOrEqual(1);
    expect([await exists(old), await exists(recent)]).toEqual([false, true]);
    expect((await pruneOldData()).aiThreads).toBe(0);
  });
});
