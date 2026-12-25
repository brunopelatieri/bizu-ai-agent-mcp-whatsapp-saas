import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withPlatformData, withPlatformScope, withTenant } from "@/db/rls";
import { aiUsage, aiUsageMonth } from "@/db/schema";
import { assertDailyBudget, dailyBudgetReached, resetBudgetCache } from "@/lib/ai/budget";
import { AiError, releasesMessage } from "@/lib/ai/errors";
import { streamModel, type StreamModelInput } from "@/lib/ai/run";
import {
  fakeKey,
  fakeModel,
  fakeProvider,
  fakeResolved,
  type FakeTurn,
  providerError,
} from "@/lib/ai/testing";
import { emptyTotals, microToUsd } from "@/lib/ai/usage";
import {
  claimMessage,
  claimPortalMessage,
  closeStaleUsage,
  closeUsage,
  monthlyMessageLimit,
  monthlyMessagesUsed,
  openUsage,
  periodOf,
  pruneUsage,
  readPlatformSpend,
  readUsageReport,
  releaseMessage,
  saveUsageProgress,
} from "@/lib/ai/usage-store";
import { hasFeature } from "@/lib/billing/features";
import { clearAi, overrideEnv, removeTenants, tenantWithLimit, TEST_MODEL } from "./ai-helpers";
import { createTenantRow } from "./channels-helpers";
import { connectOwner, createUser } from "./tenant-helpers";

/** Cota do mês, tetos em dinheiro e medição, no Postgres de verdade. */

let owner: postgres.Sql;
let userId: string;
let tenantA: string;
let tenantB: string;
let restoreEnv = () => {};

const MODEL = `${TEST_MODEL}modelo`;

beforeAll(async () => {
  owner = connectOwner();
  userId = (await createUser(owner)).id;
  tenantA = await createTenantRow(owner, "ia-a");
  tenantB = await createTenantRow(owner, "ia-b");
});

beforeEach(() => clearAi());

afterEach(async () => {
  restoreEnv();
  restoreEnv = () => {};
  for (const id of [tenantA, tenantB]) {
    await withTenant(id, (tx) => tx.delete(aiUsageMonth));
  }
});

afterAll(async () => {
  await clearAi();
  await removeTenants(owner, [tenantA, tenantB]);
  await owner.end();
});

const monthOf = async (tenantId: string) => {
  const rows = await withTenant(tenantId, (tx) => tx.select().from(aiUsageMonth));
  return rows.map(({ period, messages, portalMessages }) => ({ period, messages, portalMessages }));
};

const refused = { code: "PLAN_LIMIT_REACHED", status: 403 };

describe("hasFeature", () => {
  it("falha fechada: sem assinatura, encerrada, sem a feature ou organização suspensa", async () => {
    expect(await hasFeature(randomUUID(), "ai_chat")).toBe(false);
    expect(await hasFeature(tenantB, "ai_chat")).toBe(false);

    await tenantWithLimit(owner, tenantA, 10);
    expect(await hasFeature(tenantA, "ai_chat")).toBe(true);
    expect(await hasFeature(tenantA, "outra")).toBe(false);

    for (const status of ["expired", "canceled", "unpaid", "paused"]) {
      await tenantWithLimit(owner, tenantA, 10, { status });
      expect(await hasFeature(tenantA, "ai_chat"), status).toBe(false);
      expect(await monthlyMessageLimit(tenantA), status).toBe(0);
    }

    await tenantWithLimit(owner, tenantA, 10);
    await owner`update organization set status = 'suspended' where id = ${tenantA}`;
    expect(await hasFeature(tenantA, "ai_chat")).toBe(false);
    await owner`update organization set status = 'active' where id = ${tenantA}`;
  });
});

describe("vaga do mês", () => {
  it("corrida no limite: vinte pedidos juntos, cinco vagas, cinco passam", async () => {
    await tenantWithLimit(owner, tenantA, 5);
    const results = await Promise.allSettled(
      Array.from({ length: 20 }, () => claimMessage(tenantA)),
    );

    expect(results.filter(({ status }) => status === "fulfilled")).toHaveLength(5);
    for (const result of results) {
      if (result.status === "rejected") expect(result.reason).toMatchObject(refused);
    }
    expect(await monthlyMessagesUsed(tenantA)).toBe(5);
  });

  it.each([
    ["zero", 0],
    ["nulo", null],
    ["ausente", undefined],
  ])("limite %s sem linha no mês: nenhuma mensagem passa", async (_name, limit) => {
    await tenantWithLimit(owner, tenantA, limit);

    await expect(claimMessage(tenantA)).rejects.toMatchObject(refused);
    expect(await monthOf(tenantA)).toEqual([]);
  });

  it("organização sem plano não tem mensagem", async () => {
    await expect(claimMessage(tenantB)).rejects.toMatchObject(refused);
  });

  it("limite reduzido abaixo do uso recusa sem mexer na contagem", async () => {
    await tenantWithLimit(owner, tenantA, 3);
    for (let i = 0; i < 3; i += 1) await claimMessage(tenantA);
    await tenantWithLimit(owner, tenantA, 1);

    await expect(claimMessage(tenantA)).rejects.toMatchObject(refused);
    expect(await monthlyMessagesUsed(tenantA)).toBe(3);
  });

  it("o mês vira em UTC, e a devolução volta ao mês em que a vaga saiu", async () => {
    await tenantWithLimit(owner, tenantA, 1);
    const december = new Date("2026-12-31T23:59:59.999Z");
    const january = new Date("2027-01-01T00:00:00Z");
    const claim = await claimMessage(tenantA, december);
    await claimMessage(tenantA, january);
    await releaseMessage(claim);

    expect([periodOf(december), periodOf(january)]).toEqual(["2026-12", "2027-01"]);
    expect((await monthOf(tenantA)).sort((a, b) => a.period.localeCompare(b.period))).toEqual([
      { period: "2026-12", messages: 0, portalMessages: 0 },
      { period: "2027-01", messages: 1, portalMessages: 0 },
    ]);
    // Devolver de novo não deixa a contagem negativa.
    await releaseMessage(claim);
    expect(await monthlyMessagesUsed(tenantA, december)).toBe(0);
  });

  it("o contador do portal é próprio, com o teto do owner", async () => {
    await tenantWithLimit(owner, tenantA, 10);
    await claimMessage(tenantA);
    await claimPortalMessage(tenantA, 2);
    const claim = await claimPortalMessage(tenantA, 2);

    await expect(claimPortalMessage(tenantA, 2)).rejects.toMatchObject(refused);
    expect(await monthOf(tenantA)).toMatchObject([{ messages: 1, portalMessages: 2 }]);
    await releaseMessage(claim);
    expect(await monthOf(tenantA)).toMatchObject([{ messages: 1, portalMessages: 1 }]);
    await expect(claimPortalMessage(tenantB, 0)).rejects.toMatchObject(refused);
    expect(await monthOf(tenantB)).toEqual([]);
  });

  it("uma organização não vê nem gasta a cota de outra", async () => {
    await tenantWithLimit(owner, tenantA, 5);
    await claimMessage(tenantA);

    expect(await monthOf(tenantB)).toEqual([]);
    await expect(
      withTenant(tenantB, (tx) =>
        tx.insert(aiUsageMonth).values({ tenantId: tenantA, period: "2020-01", messages: 1 }),
      ),
    ).rejects.toThrow();
    expect(await monthlyMessagesUsed(tenantA)).toBe(1);
  });
});

/** O fluxo que a rota do chat (AC2) segue: vaga, turno e devolução conforme `releasesMessage`. */
async function turn(tenantId: string, script: FakeTurn[], values: Partial<StreamModelInput> = {}) {
  const provider = fakeProvider(script);
  const claim = await claimMessage(tenantId);

  try {
    const run = await streamModel({
      purpose: "chat",
      actor: { userId },
      resolved: fakeResolved(provider, {
        tenantId,
        model: fakeModel({ modelId: MODEL }),
      }),
      instructions: "regras",
      messages: [{ role: "user", content: "olá" }],
      abortSignal: new AbortController().signal,
      ...values,
    });
    for await (const _part of run.stream);

    return await run.done;
  } catch (error) {
    if (releasesMessage(error)) await releaseMessage(claim);
    throw error;
  }
}

describe("devolução da vaga", () => {
  beforeEach(() => tenantWithLimit(owner, tenantA, 10));
  const used = () => monthlyMessagesUsed(tenantA);

  it("erro antes do primeiro pedaço devolve", async () => {
    await expect(turn(tenantA, [{ throws: providerError(400) }])).rejects.toBeInstanceOf(AiError);
    expect(await used()).toBe(0);
  });

  it("erro depois do primeiro pedaço não devolve", async () => {
    const result = await turn(tenantA, [{ text: "oi", errorAfter: providerError(500) }]);

    expect(result.outcome).toBe("error");
    expect(await used()).toBe(1);
  });

  it("parada pela pessoa não devolve, mesmo antes do primeiro pedaço", async () => {
    const result = await turn(tenantA, [{ silent: true }], { abortSignal: AbortSignal.timeout(50) });

    expect(result.outcome).toBe("stopped");
    expect(await used()).toBe(1);
  });

  it("tempo limite não devolve", async () => {
    restoreEnv = overrideEnv({ AI_TURN_TIMEOUT_S: 0.05 });
    await expect(turn(tenantA, [{ silent: true }])).rejects.toMatchObject({ code: "AI_TIMEOUT" });
    expect(await used()).toBe(1);
  });
});

const rowsOf = (tenantId: string) =>
  withTenant(tenantId, (tx) => tx.select().from(aiUsage).where(eq(aiUsage.tenantId, tenantId)));

async function spend(
  tenantId: string | null,
  cost: bigint,
  { keyOrigin = "platform" as "platform" | "tenant", close = true } = {},
) {
  const id = await openUsage({
    tenantId,
    actor: { userId },
    purpose: "chat",
    surface: tenantId ? "app" : "admin",
    kind: "message",
    threadId: null,
    runId: null,
    provider: "fake",
    modelId: MODEL,
    keyOrigin,
  });
  const progress = {
    provider: "fake",
    modelId: MODEL,
    totals: { ...emptyTotals(), costMicroUsd: cost, costSource: "provider" as const },
  };
  if (close) {
    await closeUsage(tenantId, id, {
      ...progress,
      outcome: "ok",
      errorCode: null,
      durationMs: 1,
      firstTokenMs: 1,
    });
  } else {
    await saveUsageProgress(tenantId, id, progress);
  }
  resetBudgetCache();

  return id;
}

/** Teto do dia em cima do que o banco já tinha gasto hoje. */
async function budget(micro: number, sharePct = 100) {
  const before = (await readPlatformSpend()).total;
  restoreEnv = overrideEnv({
    AI_DAILY_BUDGET_USD: microToUsd(before) + micro / 1e6,
    AI_TENANT_DAILY_SHARE_PCT: sharePct,
  });
  resetBudgetCache();
}

describe("teto do dia", () => {
  it("o gasto de duas organizações e do /admin soma no mesmo teto", async () => {
    await budget(1_000);
    await spend(tenantA, 400n);
    await spend(tenantB, 400n);
    expect(await dailyBudgetReached(tenantA)).toBe(false);

    await spend(null, 200n);
    for (const tenant of [tenantA, tenantB, null]) {
      await expect(assertDailyBudget(tenant)).rejects.toMatchObject({
        code: "AI_BUDGET_REACHED",
        status: 429,
      });
    }
  });

  it("a fatia de uma organização para só ela", async () => {
    const before = Number((await readPlatformSpend()).total);
    await budget(10_000_000, 25);
    const share = Math.floor(((before + 10_000_000) * 25) / 100);
    await spend(tenantA, BigInt(share));

    expect(await dailyBudgetReached(tenantA)).toBe(true);
    expect(await dailyBudgetReached(tenantB)).toBe(false);
    expect(await dailyBudgetReached(null)).toBe(false);
  });

  it("a chave da organização fica fora da conta", async () => {
    await budget(1_000);
    await spend(tenantA, 999_999n, { keyOrigin: "tenant" });

    expect(await dailyBudgetReached(tenantA)).toBe(false);
  });

  it("teto zero desliga a chave da plataforma", async () => {
    restoreEnv = overrideEnv({ AI_DAILY_BUDGET_USD: 0 });
    expect(await dailyBudgetReached(null)).toBe(true);
  });

  it("o turno em curso conta pelo que gastou; o abandonado, pelo pior caso", async () => {
    const before = (await readPlatformSpend()).total;
    const id = await spend(tenantA, 100n, { close: false });
    expect((await readPlatformSpend()).total - before).toBe(100n);

    restoreEnv = overrideEnv({ AI_TURN_BUDGET_USD: 0.5, AI_TURN_TIMEOUT_S: 5 });
    await withPlatformScope("teste", (tx) =>
      tx
        .update(aiUsage)
        // Abandonada, mas ainda de hoje: a virada do dia UTC não pode derrubar o teste.
        .set({ createdAt: new Date(Date.now() - 70_000) })
        .where(eq(aiUsage.id, id)),
    );
    const now = new Date();
    if (new Date(now.getTime() - 70_000).getUTCDate() === now.getUTCDate()) {
      expect((await readPlatformSpend(now)).byTenant.get(tenantA)).toBe(500_000n);
    }

    await closeStaleUsage(now);
    expect(await rowsOf(tenantA)).toMatchObject([
      { outcome: "error", errorCode: "AI_INTERRUPTED", costMicroUsd: 500_000n },
    ]);
  });

  it("gasto de ontem não conta hoje", async () => {
    const before = (await readPlatformSpend()).total;
    const id = await spend(tenantA, 100n);
    await withPlatformScope("teste", (tx) =>
      tx
        .update(aiUsage)
        .set({ createdAt: new Date(Date.now() - 86_400_000) })
        .where(eq(aiUsage.id, id)),
    );

    expect((await readPlatformSpend()).total).toBe(before);
  });
});

describe("relatório de uso", () => {
  it("avisa quando corta as linhas mais antigas", async () => {
    await spend(tenantA, 100n);
    await spend(tenantB, 100n);

    const cut = await readUsageReport(7, { maxRows: 1 });
    expect(cut.byTenantDay).toHaveLength(1);
    expect(cut.truncated).toBe(true);

    const whole = await readUsageReport(7, { maxRows: 10_000 });
    expect(whole.truncated).toBe(false);
    expect(whole.byTenantDay.map((row) => row.tenantId)).toEqual(
      expect.arrayContaining([tenantA, tenantB]),
    );
  });
});

describe("turno de ponta a ponta no banco", () => {
  beforeEach(() => tenantWithLimit(owner, tenantA, 10));

  it("grava uma linha, com a medida e sem conteúdo", async () => {
    await turn(tenantA, [{ text: "resposta", usage: { input: 100, output: 10 } }], {
      threadId: tenantB,
      runId: tenantA,
    });
    const rows = await rowsOf(tenantA);

    expect(rows).toMatchObject([
      {
        userId,
        outcome: "ok",
        costMicroUsd: 200n,
        costSource: "estimated",
        inputTokens: 100,
        outputTokens: 10,
        steps: 1,
        threadId: tenantB,
        runId: tenantA,
      },
    ]);
    expect(JSON.stringify(rows, (_key, value) => String(value))).not.toMatch(/olá|regras|resposta/);
  });

  it("teto por turno interrompe e grava o motivo", async () => {
    restoreEnv = overrideEnv({ AI_TURN_BUDGET_USD: 0.0003 });
    const { jsonSchema, tool } = await import("ai");
    const step: FakeTurn = { tools: [{ name: "listar" }], usage: { input: 100, output: 10 } };
    const result = await turn(tenantA, Array.from({ length: 8 }, () => step), {
      tools: {
        listar: tool({
          inputSchema: jsonSchema<object>({ type: "object", properties: {} }),
          execute: async () => "ok",
        }),
      },
    });

    expect(result).toMatchObject({ outcome: "error", errorCode: "AI_BUDGET_REACHED" });
    expect(await rowsOf(tenantA)).toMatchObject([
      { outcome: "error", errorCode: "AI_BUDGET_REACHED", costMicroUsd: 400n, steps: 2 },
    ]);
  });

  it("teto do dia atingido recusa antes de abrir linha; com a chave própria, roda", async () => {
    restoreEnv = overrideEnv({ AI_DAILY_BUDGET_USD: 0 });
    resetBudgetCache();
    await expect(turn(tenantA, [{ text: "oi" }])).rejects.toMatchObject({
      code: "AI_BUDGET_REACHED",
    });
    expect(await rowsOf(tenantA)).toEqual([]);

    const provider = fakeProvider([{ text: "oi" }]);
    const model = fakeModel({ modelId: MODEL, inputUsdPerMtok: null });
    const result = await turn(tenantA, [], {
      resolved: fakeResolved(provider, { tenantId: tenantA, key: fakeKey("tenant"), model }),
    });
    expect(result.outcome).toBe("ok");
    expect(await rowsOf(tenantA)).toMatchObject([{ keyOrigin: "tenant", costMicroUsd: null }]);
  });

  it("gravação atrasada não reabre nem muda um turno fechado", async () => {
    const id = await spend(tenantA, 100n);
    await saveUsageProgress(tenantA, id, {
      provider: "x",
      modelId: "x",
      totals: { ...emptyTotals(), costMicroUsd: 9n },
    });

    expect(await rowsOf(tenantA)).toMatchObject([{ costMicroUsd: 100n, modelId: MODEL }]);
  });

  it("a poda usa o prazo da variável e alcança todas as organizações", async () => {
    const [old, recent, platform] = [
      await spend(tenantA, 1n),
      await spend(tenantA, 1n),
      await spend(null, 1n),
    ];
    restoreEnv = overrideEnv({ AI_USAGE_RETENTION_DAYS: 31 });
    const age = (days: number) => new Date(Date.now() - days * 86_400_000);
    await withPlatformScope("teste", async (tx) => {
      await tx.update(aiUsage).set({ createdAt: age(400) }).where(eq(aiUsage.id, old));
      await tx.update(aiUsage).set({ createdAt: age(400) }).where(eq(aiUsage.id, platform));
      await tx.update(aiUsage).set({ createdAt: age(30) }).where(eq(aiUsage.id, recent));
    });
    await pruneUsage();

    expect((await rowsOf(tenantA)).map(({ id }) => id)).toEqual([recent]);
    expect(
      await withPlatformData((tx) => tx.select().from(aiUsage).where(eq(aiUsage.id, platform))),
    ).toEqual([]);
  });

  it("o banco recusa custo desconhecido na chave da plataforma e dois atores na linha", async () => {
    const base = {
      tenantId: tenantA,
      purpose: "chat",
      surface: "app",
      provider: "fake",
      modelId: MODEL,
      keyOrigin: "platform",
    } as const;
    await expect(
      withTenant(tenantA, (tx) => tx.insert(aiUsage).values({ ...base, userId })),
    ).rejects.toThrow();
    await expect(
      withTenant(tenantA, (tx) =>
        tx.insert(aiUsage).values({ ...base, costMicroUsd: 0n, userId, customerId: randomUUID() }),
      ),
    ).rejects.toThrow();
  });
});
