import { and, desc, eq, gte, inArray, lt, or, type SQL, sql } from "drizzle-orm";
import { scopeTenantId, type Scope, type Tx, withPlatformScope, withScope, withTenant } from "@/db/rls";
import { aiUsage, aiUsageMonth, member, organization, user } from "@/db/schema";
import {
  type AiKeyOrigin,
  type AiOutcome,
  type AiPurpose,
  type AiSurface,
  type AiUsageKind,
  agentPurposes,
} from "@/lib/ai/constants";
import { AiError, type AiErrorCode } from "@/lib/ai/errors";
import { emptyTotals, type UsageTotals, usdToMicro } from "@/lib/ai/usage";
import { loadEffectivePlan } from "@/lib/billing/features";
import { getEnv } from "@/lib/env";

/**
 * Único escritor de `ai_usage` e `ai_usage_month`. Nenhuma linha guarda conteúdo de conversa.
 *
 * A soma e a poda que atravessam organizações usam `withPlatformScope`, nunca `withPlatformData`: este
 * só enxerga linhas com `tenant_id` nulo, e o teto do dia daria perto de zero.
 */

export type AiActor = { userId: string } | { portalUserId: string; customerId: string };

export type OpenUsageInput = {
  tenantId: string | null;
  /** `userId: null`: trabalho sem pessoa na frente, como os vetores de um documento. */
  actor: AiActor | { userId: null };
  purpose: AiPurpose;
  surface: AiSurface;
  kind: AiUsageKind;
  threadId: string | null;
  runId: string | null;
  provider: string;
  modelId: string;
  keyOrigin: AiKeyOrigin;
};

/** Como o turno está agora. Leva o modelo: a troca para o reserva chega à linha por aqui. */
export type UsageProgress = { provider: string; modelId: string; totals: UsageTotals };

export type UsageClose = UsageProgress & {
  outcome: Exclude<AiOutcome, "running">;
  errorCode: AiErrorCode | null;
  durationMs: number;
  firstTokenMs: number | null;
};

const scopeOf = (tenantId: string | null): Scope =>
  tenantId ? { kind: "tenant", tenantId } : { kind: "platform" };

/** Abre a linha antes da primeira chamada ao provedor. Falhou: o turno não roda. */
export const openUsage = (input: OpenUsageInput): Promise<string> =>
  withScope(scopeOf(input.tenantId), (tx) => openUsageIn(tx, input));

/** O mesmo, na transação de quem conta as linhas antes de abrir a sua (`acquireTurn`, no portal). */
export async function openUsageIn(tx: Tx, input: OpenUsageInput): Promise<string> {
  const { actor, tenantId, ...values } = input;
  const [row] = await tx
    .insert(aiUsage)
    .values({
      ...values,
      ...actor,
      tenantId: scopeTenantId(scopeOf(tenantId)),
      costMicroUsd: 0n,
    })
    .returning({ id: aiUsage.id });
  if (!row) throw new Error("ai_usage não foi aberta");

  return row.id;
}

const progressValues = ({ provider, modelId, totals }: UsageProgress) => ({
  provider,
  modelId,
  inputTokens: totals.tokens.input,
  cacheReadTokens: totals.tokens.cacheRead,
  cacheWriteTokens: totals.tokens.cacheWrite,
  outputTokens: totals.tokens.output,
  reasoningTokens: totals.tokens.reasoning,
  costMicroUsd: totals.costMicroUsd,
  costSource: totals.costSource,
  steps: totals.steps,
  toolCalls: totals.toolCalls,
});

/** Só linha aberta: gravação atrasada de um passo não reabre nem altera um turno já fechado. */
const openRow = (id: string) => and(eq(aiUsage.id, id), eq(aiUsage.outcome, "running"));

/** Depois de cada passo: o teto do dia enxerga o gasto do turno em curso. */
export async function saveUsageProgress(
  tenantId: string | null,
  id: string,
  progress: UsageProgress,
) {
  await withScope(scopeOf(tenantId), (tx) =>
    tx.update(aiUsage).set(progressValues(progress)).where(openRow(id)),
  );
}

/** A linha aberta por um turno que falhou antes de falar com o modelo: sem custo, e fora das contagens. */
export const abandonUsage = (
  tenantId: string | null,
  id: string,
  { provider, modelId, errorCode }: { provider: string; modelId: string; errorCode: AiErrorCode },
) =>
  closeUsage(tenantId, id, {
    provider,
    modelId,
    totals: emptyTotals(),
    outcome: "error",
    errorCode,
    durationMs: 0,
    firstTokenMs: null,
  });

export async function closeUsage(tenantId: string | null, id: string, close: UsageClose) {
  await withScope(scopeOf(tenantId), (tx) =>
    tx
      .update(aiUsage)
      .set({
        ...progressValues(close),
        outcome: close.outcome,
        errorCode: close.errorCode,
        durationMs: close.durationMs,
        firstTokenMs: close.firstTokenMs,
      })
      .where(openRow(id)),
  );
}

/** Mês civil em UTC, `AAAA-MM`. */
export const periodOf = (now = new Date()) => now.toISOString().slice(0, 7);

/**
 * Mensagens por mês do plano. **Ausente, `null` ou plano que não vale = zero** (falha fechada), ao
 * contrário das outras métricas, em que ausente é ilimitado.
 */
export async function monthlyMessageLimit(tenantId: string): Promise<number> {
  const limit = (await loadEffectivePlan(tenantId))?.limits.ai_messages_month;

  return typeof limit === "number" && limit > 0 ? limit : 0;
}

type Counter = "messages" | "portalMessages";

/** A vaga reivindicada. Guarda o mês: a devolução na virada volta ao mês certo. */
export type MessageClaim = { tenantId: string; period: string; counter: Counter };

async function claim(tenantId: string, counter: Counter, limit: number, now: Date) {
  const period = periodOf(now);
  const column = aiUsageMonth[counter];
  const name = sql.identifier(column.name);
  // Uma instrução só: a trava da linha serializa as corridas. O `where` do `select` fecha o caso sem
  // linha no mês, em que o `insert` passaria mesmo com limite zero.
  const result = await withTenant(tenantId, (tx) =>
    tx.execute(sql`
      insert into ${aiUsageMonth} (tenant_id, period, ${name})
      select ${tenantId}::uuid, ${period}::text, 1 where ${limit}::int > 0
      on conflict (tenant_id, period) do update
        set ${name} = ${column} + 1, updated_at = now()
        where ${column} < ${limit}::int
      returning 1
    `),
  );
  if (result.length !== 1) throw new AiError("PLAN_LIMIT_REACHED");

  return { tenantId, period, counter } satisfies MessageClaim;
}

/**
 * Reivindica uma mensagem da cota do plano, antes de qualquer chamada ao provedor. Só com a chave da
 * plataforma, e nunca na continuação (`kind = continue`). Lança `PLAN_LIMIT_REACHED`.
 */
export async function claimMessage(tenantId: string, now = new Date()): Promise<MessageClaim> {
  return claim(tenantId, "messages", await monthlyMessageLimit(tenantId), now);
}

/** O maior `integer` do Postgres: sem teto próprio, o portal só conta. */
const NO_CAP = 2_147_483_647;

/**
 * O teto mensal que o owner deu ao portal. Vale também com a chave da organização. `null`: sem teto, e
 * conta do mesmo jeito, para o teto criado no meio do mês valer sobre o mês inteiro.
 */
export async function claimPortalMessage(tenantId: string, cap: number | null, now = new Date()) {
  return claim(tenantId, "portalMessages", Math.max(0, Math.trunc(cap ?? NO_CAP)), now);
}

/** Devolve a vaga. Quem decide se devolve é `releasesMessage` (`errors.ts`). */
export async function releaseMessage({ tenantId, period, counter }: MessageClaim) {
  const column = aiUsageMonth[counter];

  await withTenant(tenantId, (tx) =>
    tx
      .update(aiUsageMonth)
      .set({ [counter]: sql`greatest(0, ${column} - 1)`, updatedAt: sql`now()` })
      .where(and(eq(aiUsageMonth.tenantId, tenantId), eq(aiUsageMonth.period, period))),
  );
}

async function monthlyUsed(tenantId: string, counter: Counter, now: Date): Promise<number> {
  const [row] = await withTenant(tenantId, (tx) =>
    tx
      .select({ used: aiUsageMonth[counter] })
      .from(aiUsageMonth)
      .where(and(eq(aiUsageMonth.tenantId, tenantId), eq(aiUsageMonth.period, periodOf(now)))),
  );

  return row?.used ?? 0;
}

export const monthlyMessagesUsed = (tenantId: string, now = new Date()) =>
  monthlyUsed(tenantId, "messages", now);

/** As do portal, com qualquer chave. Com a da plataforma, também estão em `monthlyMessagesUsed`. */
export const monthlyPortalMessagesUsed = (tenantId: string, now = new Date()) =>
  monthlyUsed(tenantId, "portalMessages", now);

const isMessage = () => and(eq(aiUsage.purpose, "chat"), eq(aiUsage.kind, "message"));

/** A mensagem que conta: a falha antes do primeiro pedaço foi devolvida (`releasesMessage`). */
const counted = () =>
  and(
    isMessage(),
    sql`not (${aiUsage.outcome} = 'error' and ${aiUsage.firstTokenMs} is null and ${aiUsage.errorCode} is distinct from 'AI_INTERRUPTED')`,
  );

/**
 * As mensagens de hoje de uma ficha no portal, com a que está em curso. O dia é o de Brasília, e não o UTC
 * dos tetos em dinheiro: a recusa diz "volte amanhã" ao cliente. A recusa do modelo também conta, embora
 * devolva as vagas do mês: sem isso, repetir um pedido recusado chamaria o provedor sem limite. Para decidir, só sob a
 * trava da pessoa e abrindo a linha na mesma transação (`acquireTurn`).
 */
export async function customerMessagesToday(tx: Tx, customerId: string, now = new Date()) {
  const [row] = await tx
    .select({ used: sql<number>`count(*)::int` })
    .from(aiUsage)
    .where(
      and(
        eq(aiUsage.customerId, customerId),
        eq(aiUsage.surface, "portal"),
        gte(
          aiUsage.createdAt,
          sql`date_trunc('day', ${instant(now)} at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo'`,
        ),
        or(counted(), and(isMessage(), eq(aiUsage.errorCode, "AI_REFUSED"))),
      ),
    );

  return row?.used ?? 0;
}

/**
 * Mensagens do mês por pessoa da equipe, para o owner: contagem, sem conteúdo. Segue a regra da vaga: a
 * falha antes do primeiro pedaço foi devolvida e não conta. Quem saiu da equipe aparece sem nome.
 */
export async function monthlyMessagesByPerson(tenantId: string, now = new Date()) {
  const messages = sql<number>`count(*)::int`;

  return withTenant(tenantId, (tx) =>
    tx
      .select({ userId: member.userId, name: sql<string | null>`max(${user.name})`, messages })
      .from(aiUsage)
      .leftJoin(
        member,
        and(eq(member.userId, aiUsage.userId), eq(member.organizationId, aiUsage.tenantId)),
      )
      .leftJoin(user, eq(user.id, member.userId))
      .where(
        and(
          eq(aiUsage.tenantId, tenantId),
          eq(aiUsage.surface, "app"),
          gte(aiUsage.createdAt, instant(new Date(`${periodOf(now)}-01T00:00:00Z`))),
          counted(),
        ),
      )
      .groupBy(member.userId)
      .orderBy(desc(messages), member.userId),
  );
}

const instant = (value: Date) => sql`${value.toISOString()}::timestamptz`;

/**
 * Turno aberto há mais tempo que o limite: o processo caiu antes de fechar. O custo real é
 * desconhecido, e conta o pior caso. A folga evita fechar um turno que está terminando agora.
 */
export const STALE_GRACE_MS = 60_000;

/** Execução de agente tem prazo e teto próprios: medida pela régua do chat, seria fechada em curso. */
const ofAgent = () => inArray(aiUsage.purpose, [...agentPurposes]);

function staleRunning(now: Date) {
  const { AI_TURN_TIMEOUT_S, AGENT_RUN_TIMEOUT_S } = getEnv();
  const before = (seconds: number) =>
    instant(new Date(now.getTime() - seconds * 1000 - STALE_GRACE_MS));

  return sql`${aiUsage.outcome} = 'running' and ${aiUsage.createdAt} < case when ${ofAgent()} then ${before(AGENT_RUN_TIMEOUT_S)} else ${before(AI_TURN_TIMEOUT_S)} end`;
}

function worstCase() {
  const { AI_TURN_BUDGET_USD, AGENT_RUN_BUDGET_USD } = getEnv();
  const ceiling = (usd: number) => sql`${usdToMicro(usd).toString()}::bigint`;

  return sql<bigint>`greatest(${aiUsage.costMicroUsd}, case when ${ofAgent()} then ${ceiling(AGENT_RUN_BUDGET_USD)} else ${ceiling(AI_TURN_BUDGET_USD)} end)`;
}

/** Fecha as linhas abandonadas (`AI_INTERRUPTED`). Devolve quantas. */
export async function closeStaleUsage(now = new Date()) {
  const rows = await withPlatformScope("uso de IA abandonado", (tx) =>
    tx
      .update(aiUsage)
      .set({
        outcome: "error",
        errorCode: "AI_INTERRUPTED" satisfies AiErrorCode,
        costMicroUsd: sql`case when ${aiUsage.keyOrigin} = 'platform' then ${worstCase()} else ${aiUsage.costMicroUsd} end`,
        costSource: "estimated",
      })
      .where(staleRunning(now))
      .returning({ id: aiUsage.id }),
  );

  return rows.length;
}

/** Poda por `AI_USAGE_RETENTION_DAYS`. A cota do mês (`ai_usage_month`) fica. */
export async function pruneUsage(now = new Date()) {
  const cutoff = new Date(now.getTime() - getEnv().AI_USAGE_RETENTION_DAYS * 86_400_000);
  const rows = await withPlatformScope("retenção do uso de IA", (tx) =>
    tx.delete(aiUsage).where(lt(aiUsage.createdAt, instant(cutoff))).returning({ id: aiUsage.id }),
  );

  return rows.length;
}

/**
 * LGPD, na transação de quem chama (`src/lib/lgpd/ai-data.ts`). A pessoa sai da linha, e a linha fica
 * como contagem: a conta é anonimizada, não apagada, e o `on delete set null` não dispara.
 */
export async function forgetUsageActor(
  tx: Tx,
  person: { userId?: string; portalUserId?: string; customerId?: string },
) {
  const { userId, portalUserId, customerId } = person;
  const same = [
    userId && eq(aiUsage.userId, userId),
    portalUserId && eq(aiUsage.portalUserId, portalUserId),
    customerId && eq(aiUsage.customerId, customerId),
  ].filter(Boolean) as SQL[];
  if (same.length === 0) return;

  await tx
    .update(aiUsage)
    .set({ userId: null, portalUserId: null, customerId: null })
    .where(or(...same));
}

/** O uso e as cotas da organização excluída. */
export async function deleteTenantUsage(tx: Tx, tenantId: string) {
  await tx.delete(aiUsage).where(eq(aiUsage.tenantId, tenantId));
  await tx.delete(aiUsageMonth).where(eq(aiUsageMonth.tenantId, tenantId));
}

export const utcDayStart = (now = new Date()) =>
  new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

export type PlatformSpend = { total: bigint; byTenant: Map<string, bigint> };

/** Gasto do dia (UTC) com as chaves da plataforma, somando todas as organizações e o `/admin`. */
export async function readPlatformSpend(now = new Date()): Promise<PlatformSpend> {
  const rows = await withPlatformScope("orçamento de IA", (tx) =>
    tx
      .select({
        tenantId: aiUsage.tenantId,
        cost: sql<string>`coalesce(sum(case when ${staleRunning(now)} then ${worstCase()} else ${aiUsage.costMicroUsd} end), 0)::text`,
      })
      .from(aiUsage)
      .where(and(eq(aiUsage.keyOrigin, "platform"), gte(aiUsage.createdAt, instant(utcDayStart(now)))))
      .groupBy(aiUsage.tenantId),
  );
  const byTenant = new Map<string, bigint>();
  let total = 0n;

  for (const row of rows) {
    const cost = BigInt(row.cost);
    total += cost;
    if (row.tenantId) byTenant.set(row.tenantId, cost);
  }

  return { total, byTenant };
}

/**
 * O que os agentes de uma organização gastaram no mês (UTC) com a chave da plataforma: execuções, testes
 * e avaliações. Vetores ficam fora, com limite próprio.
 */
export async function agentSpendThisMonth(tenantId: string, now = new Date()): Promise<bigint> {
  const [row] = await withTenant(tenantId, (tx) =>
    tx
      .select({
        cost: sql<string>`coalesce(sum(case when ${staleRunning(now)} then ${worstCase()} else ${aiUsage.costMicroUsd} end), 0)::text`,
      })
      .from(aiUsage)
      .where(
        and(
          eq(aiUsage.tenantId, tenantId),
          eq(aiUsage.keyOrigin, "platform"),
          ofAgent(),
          gte(aiUsage.createdAt, instant(new Date(`${periodOf(now)}-01T00:00:00Z`))),
        ),
      ),
  );

  return BigInt(row?.cost ?? "0");
}

/** Linhas de organização por dia. Passou disso, `truncated` avisa: a tela não pode parecer completa. */
export const REPORT_ROWS = 200;

/** O relatório de `/admin/ia`: contagens e custo, sem nenhum dado de pessoa nem de conversa. */
export async function readUsageReport(
  days: number,
  { now = new Date(), maxRows = REPORT_ROWS }: { now?: Date; maxRows?: number } = {},
) {
  const since = new Date(utcDayStart(now).getTime() - (days - 1) * 86_400_000);
  const recent = gte(aiUsage.createdAt, instant(since));
  const day = sql<string>`to_char(${aiUsage.createdAt} at time zone 'UTC', 'YYYY-MM-DD')`;
  const totals = {
    turns: sql<number>`count(*)::int`,
    failures: sql<number>`(count(*) filter (where ${aiUsage.outcome} in ('error', 'timeout')))::int`,
    platformCost: sql<string>`coalesce(sum(${aiUsage.costMicroUsd}) filter (where ${aiUsage.keyOrigin} = 'platform'), 0)::text`,
    tenantCost: sql<string>`coalesce(sum(${aiUsage.costMicroUsd}) filter (where ${aiUsage.keyOrigin} = 'tenant'), 0)::text`,
  };

  return withPlatformScope("relatório de uso de IA", async (tx: Tx) => {
    const byTenantDay = await tx
      .select({ day, tenantId: aiUsage.tenantId, tenantName: organization.name, ...totals })
      .from(aiUsage)
      .leftJoin(organization, eq(organization.id, aiUsage.tenantId))
      .where(recent)
      .groupBy(day, aiUsage.tenantId, organization.name)
      .orderBy(desc(day), desc(sql`count(*)`))
      .limit(maxRows + 1);
    const byModel = await tx
      .select({
        provider: aiUsage.provider,
        modelId: aiUsage.modelId,
        inputTokens: sql<string>`sum(${aiUsage.inputTokens})::text`,
        outputTokens: sql<string>`sum(${aiUsage.outputTokens})::text`,
        ...totals,
      })
      .from(aiUsage)
      .where(recent)
      .groupBy(aiUsage.provider, aiUsage.modelId)
      .orderBy(desc(sql`count(*)`))
      .limit(20);

    return {
      since,
      byTenantDay: byTenantDay.slice(0, maxRows),
      truncated: byTenantDay.length > maxRows,
      byModel,
    };
  });
}
