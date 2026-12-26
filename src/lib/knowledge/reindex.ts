import { and, desc, eq, gte, inArray } from "drizzle-orm";
import { logError } from "@/api/log";
import { type Tx, withPlatformScope, withTenant } from "@/db/rls";
import { auditLog, knowledgeBase, organization } from "@/db/schema";
import { listCatalog } from "@/lib/ai/catalog";
import { KNOWLEDGE_DIMENSIONS } from "@/lib/ai/constants";
import { AiError } from "@/lib/ai/errors";
import { modelRef, resolveEmbedding } from "@/lib/ai/resolve";
import { embedModel } from "@/lib/ai/run";
import { estimateCost, estimatedTokens, microToUsd, tokensFromBytes } from "@/lib/ai/usage";
import { type AuditAction, auditInTransaction } from "@/lib/audit";
import { getEnv } from "@/lib/env";
import { embeddingOptions, type KnowledgeActor, requireBase } from "@/lib/knowledge/base-store";
import {
  chunksWithoutNext,
  clearNextVectors,
  countWithoutNext,
  promoteNextVectors,
  reindexCounts,
  setNextVectors,
} from "@/lib/knowledge/chunk-store";
import { TRANSIENT } from "@/lib/knowledge/ingest";
import {
  knowledgeLimits,
  REINDEX_BATCH,
  REINDEX_INTERVAL_MS,
  requireKnowledgeLimits,
} from "@/lib/knowledge/limits";
import { enqueueReindex } from "@/lib/knowledge/queue";
import type { KnowledgeReindexView } from "@/lib/schemas/knowledge";
import { TenantRuleError } from "@/lib/tenant/errors";

/**
 * Troca do modelo de vetores de uma base (`spec-conhecimento.md`, KB3). O vetor novo vai para
 * `embedding_next` enquanto a busca segue no antigo; com todos prontos, **uma** transação troca.
 *
 * Toda escrita trava a linha da base antes (a mesma ordem da preparação e da exclusão) e confere que a
 * troca ainda é a mesma: cancelar ou recomeçar no meio não deixa vetor de sobra. Nada aqui escreve
 * conteúdo de trecho em log, em erro nem na fila.
 */

type Job = { tenantId: string; baseId: string };

const target = (baseId: string) => ({ type: "knowledge_base", id: baseId });

/** As entradas da auditoria desta base: é nelas que moram o limite de 24 h e o desfecho. */
const history = (tx: Tx, baseId: string, actions: AuditAction[], since?: Date) =>
  tx
    .select({
      action: auditLog.action,
      metadata: auditLog.metadata,
      at: auditLog.createdAt,
    })
    .from(auditLog)
    .where(
      and(
        eq(auditLog.targetType, "knowledge_base"),
        eq(auditLog.targetId, baseId),
        inArray(auditLog.action, actions),
        since ? gte(auditLog.createdAt, since) : undefined,
      ),
    )
    .orderBy(desc(auditLog.createdAt))
    .limit(1);

/** Quando a base pode trocar de novo, ou `null` se já pode. */
async function availableAt(tx: Tx, baseId: string) {
  const since = new Date(Date.now() - REINDEX_INTERVAL_MS);
  const [started] = await history(tx, baseId, ["knowledge.reindex_started"], since);

  return started ? new Date(started.at.getTime() + REINDEX_INTERVAL_MS) : null;
}

const OUTCOMES = {
  "knowledge.reindexed": "done",
  "knowledge.reindex_cancelled": "cancelled",
  "knowledge.reindex_failed": "failed",
} as const;

export async function reindexOverview(
  tenantId: string,
  baseId: string,
): Promise<KnowledgeReindexView> {
  const state = await withTenant(tenantId, async (tx) => {
    const base = await requireBase(tx, baseId);
    const [last] = await history(tx, baseId, [
      "knowledge.reindex_started",
      ...(Object.keys(OUTCOMES) as AuditAction[]),
    ]);

    return {
      base,
      last,
      counts: await reindexCounts(tx, baseId),
      availableAt: await availableAt(tx, baseId),
    };
  });
  const { base, counts, last } = state;

  const catalog = await listCatalog();
  const named = (ref: string) => ({
    ref,
    label: catalog.find((model) => modelRef(model) === ref)?.label ?? ref,
  });
  const tokens = tokensFromBytes(counts.bytes);
  const options = (await embeddingOptions())
    .filter((option) => option.ref !== base.embeddingModelRef)
    .map((option) => {
      const model = catalog.find((row) => modelRef(row) === option.ref);
      const cost = model ? estimateCost(model, estimatedTokens(tokens, 0)) : null;

      return { ...option, costUsd: cost === null ? null : microToUsd(cost) };
    });

  return {
    status: base.status,
    currentModel: named(base.embeddingModelRef),
    nextModel: base.embeddingNextModelRef ? named(base.embeddingNextModelRef) : null,
    chunks: counts.total,
    done: counts.done,
    tokens,
    options,
    availableAt: state.availableAt?.toISOString() ?? null,
    lastRun:
      last && last.action !== "knowledge.reindex_started"
        ? {
            outcome: OUTCOMES[last.action as keyof typeof OUTCOMES],
            reason: (last.metadata as { reason?: string }).reason ?? null,
            at: last.at.toISOString(),
          }
        : null,
  };
}

/** O modelo de destino precisa de chave e preço antes de gastar a troca do dia. */
async function assertUsable(tenantId: string, ref: string) {
  if (!(await embeddingOptions()).some((option) => option.ref === ref)) {
    throw new TenantRuleError(400, "KNOWLEDGE_MODEL_INVALID", "Escolha um modelo de vetores disponível.");
  }
  try {
    await resolveEmbedding({ tenantId, modelRef: ref });
  } catch (error) {
    if (!(error instanceof AiError)) throw error;
    throw new TenantRuleError(503, "KNOWLEDGE_MODEL_UNAVAILABLE", error.message, {
      reason: error.aiCode,
    });
  }
}

export async function startReindex(
  tenantId: string,
  baseId: string,
  nextRef: string,
  actor: KnowledgeActor,
) {
  await requireKnowledgeLimits(tenantId);
  await assertUsable(tenantId, nextRef);

  await withTenant(tenantId, async (tx) => {
    // A trava faz de duas trocas ao mesmo tempo uma só.
    const base = await requireBase(tx, baseId, { lock: true });
    if (base.status !== "ready") {
      throw new TenantRuleError(
        409,
        "KNOWLEDGE_REINDEXING",
        "Esta base já está trocando de modelo.",
      );
    }
    if (base.embeddingModelRef === nextRef) {
      throw new TenantRuleError(400, "KNOWLEDGE_SAME_MODEL", "A base já usa este modelo.");
    }
    if (await availableAt(tx, baseId)) {
      throw new TenantRuleError(
        429,
        "KNOWLEDGE_REINDEX_LIMIT",
        "Só é possível trocar o modelo de uma base uma vez a cada 24 horas.",
      );
    }

    await tx
      .update(knowledgeBase)
      .set({ status: "reindexing", embeddingNextModelRef: nextRef })
      .where(eq(knowledgeBase.id, baseId));
    await auditInTransaction(tx, "knowledge.reindex_started", {
      actor: { id: actor.userId },
      tenantId,
      target: target(baseId),
      metadata: { chunks: base.chunks },
      ip: actor.ip,
    });
  });
  await enqueueReindex(tenantId, baseId);
}

/** Base parada no modelo antigo, sem nenhum vetor do novo. */
async function discard(tx: Tx, baseId: string) {
  await clearNextVectors(tx, baseId);
  await tx
    .update(knowledgeBase)
    .set({ status: "ready", embeddingNextModelRef: null })
    .where(eq(knowledgeBase.id, baseId));
}

export async function cancelReindex(tenantId: string, baseId: string, actor: KnowledgeActor) {
  await withTenant(tenantId, async (tx) => {
    const base = await requireBase(tx, baseId, { lock: true });
    if (base.status !== "reindexing") {
      throw new TenantRuleError(
        409,
        "KNOWLEDGE_NOT_REINDEXING",
        "Esta base não está trocando de modelo.",
      );
    }

    await discard(tx, baseId);
    await auditInTransaction(tx, "knowledge.reindex_cancelled", {
      actor: { id: actor.userId },
      tenantId,
      target: target(baseId),
      ip: actor.ip,
    });
  });
}

const findBase = async (tx: Tx, baseId: string, { lock = false } = {}) => {
  const query = tx.select().from(knowledgeBase).where(eq(knowledgeBase.id, baseId));
  const [base] = await (lock ? query.for("update") : query);

  return base;
};

/**
 * A base travada, se a troca para `nextRef` ainda é a que está em curso; senão `null` (cancelada,
 * recomeçada ou base excluída).
 */
async function lockSwitch(tx: Tx, baseId: string, nextRef: string) {
  const base = await findBase(tx, baseId, { lock: true });

  return base?.status === "reindexing" && base.embeddingNextModelRef === nextRef ? base : null;
}

/** Falhou de vez: a base volta a como estava, e a tela mostra o motivo. */
function abort({ tenantId, baseId }: Job, nextRef: string, reason: string) {
  return withTenant(tenantId, async (tx) => {
    if (!(await lockSwitch(tx, baseId, nextRef))) return;

    await discard(tx, baseId);
    await auditInTransaction(tx, "knowledge.reindex_failed", {
      actor: { type: "system", id: null },
      tenantId,
      target: target(baseId),
      metadata: { reason },
    });
  });
}

/** A virada, em uma transação. `false`: entrou trecho sem o vetor novo, e ainda há o que fazer. */
function flip({ tenantId, baseId }: Job, nextRef: string) {
  return withTenant(tenantId, async (tx) => {
    if (!(await lockSwitch(tx, baseId, nextRef))) return true;
    if ((await countWithoutNext(tx, baseId)) > 0) return false;

    await promoteNextVectors(tx, baseId, nextRef);
    const [base] = await tx
      .update(knowledgeBase)
      .set({ embeddingModelRef: nextRef, embeddingNextModelRef: null, status: "ready" })
      .where(eq(knowledgeBase.id, baseId))
      .returning({ chunks: knowledgeBase.chunks });
    await auditInTransaction(tx, "knowledge.reindexed", {
      actor: { type: "system", id: null },
      tenantId,
      target: target(baseId),
      metadata: { chunks: base?.chunks ?? 0 },
    });

    return true;
  });
}

/** Sem a feature no plano ou fora do acesso pleno, a troca espera: ela gasta, como a preparação. */
async function mayRun(tenantId: string) {
  const [tenant] = await withTenant(tenantId, (tx) =>
    tx
      .select({ status: organization.status, accessMode: organization.accessMode })
      .from(organization)
      .where(eq(organization.id, tenantId)),
  );
  if (tenant?.status !== "active" || tenant.accessMode !== "full") return false;

  return (await knowledgeLimits(tenantId)) !== null;
}

/** Os lotes que faltam e a virada. Para sem erro quando a troca deixa de existir ou precisa esperar. */
async function advance(job: Job, nextRef: string) {
  const { tenantId, baseId } = job;

  for (;;) {
    if (!(await mayRun(tenantId))) return;
    const batch = await withTenant(tenantId, (tx) => chunksWithoutNext(tx, baseId, REINDEX_BATCH));
    if (batch.length === 0) {
      // Sem lote não há chamada ao modelo para recusar: o destino pode ter sido desligado.
      await resolveEmbedding({ tenantId, modelRef: nextRef });
      if (await flip(job, nextRef)) return;
      continue;
    }

    const { vectors } = await embedModel({
      purpose: "embedding",
      modelRef: nextRef,
      values: batch.map((chunk) => chunk.content),
      kind: "document",
      tenantId,
      userId: null,
    });
    if (vectors.some((vector) => vector.length !== KNOWLEDGE_DIMENSIONS)) {
      throw new AiError("AI_NO_MODEL");
    }

    const stored = await withTenant(tenantId, async (tx) => {
      if (!(await lockSwitch(tx, baseId, nextRef))) return false;
      await setNextVectors(
        tx,
        batch.map(({ id }, index) => ({ id, vector: vectors[index] as number[] })),
      );
      return true;
    });
    if (!stored) return;
  }
}

/**
 * O trabalho de `knowledge.reindex`. Idempotente e retomável (só o que está sem o vetor novo). **Não
 * roda dentro de uma transação**: os vetores vêm do provedor, sem conexão presa.
 */
export async function reindexBase(job: Job, { lastAttempt = false } = {}) {
  if (!getEnv().KNOWLEDGE_ENABLED) return;
  const base = await withTenant(job.tenantId, (tx) => findBase(tx, job.baseId));
  const nextRef = base?.embeddingNextModelRef;
  if (base?.status !== "reindexing" || !nextRef) return;

  try {
    await advance(job, nextRef);
  } catch (error) {
    const code = error instanceof AiError ? error.aiCode : null;
    // O teto do dia não é defeito: a varredura retoma na próxima janela.
    if (code === "AI_BUDGET_REACHED") return;
    if (code && !TRANSIENT.includes(code)) {
      await abort(job, nextRef, code);
      return;
    }

    if (lastAttempt) await abort(job, nextRef, code ?? "AI_ERROR");
    // Erro novo, sem `cause`: o do banco traz conteúdo e vetor nos parâmetros.
    const kind = code ?? (error instanceof Error ? error.name : "?");
    const safe = new Error(`knowledge.reindex (${kind})`);
    logError("Falha ao trocar o modelo de vetores da base", safe);
    throw safe;
  }
}

/** Troca parada (fila perdida, teto do dia, plano) volta à fila. */
export async function sweepReindexing() {
  if (!getEnv().KNOWLEDGE_ENABLED) return;

  const stalled = await withPlatformScope("knowledge.sweep", (tx) =>
    tx
      .select({ tenantId: knowledgeBase.tenantId, id: knowledgeBase.id })
      .from(knowledgeBase)
      .where(eq(knowledgeBase.status, "reindexing"))
      .orderBy(knowledgeBase.updatedAt)
      .limit(500),
  );

  // A fila é `exclusive` por base: a que já tem job vivo não é repetida.
  for (const { tenantId, id } of stalled) await enqueueReindex(tenantId, id);
}
