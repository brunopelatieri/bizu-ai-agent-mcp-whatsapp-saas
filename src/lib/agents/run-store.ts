import { and, asc, count, desc, eq, type SQL, sql } from "drizzle-orm";
import { type Tx, withPlatformScope, withTenant } from "@/db/rls";
import { agentRun, agentRunStep, agentVersion, member, user } from "@/db/schema";
import type { AgentRunRow, AgentRunStepRow } from "@/db/schema/agents";
import type { RunPlan } from "@/lib/agents/compose";
import { agentError, type RunFailure } from "@/lib/agents/errors";
import { AGENT_RUN_LIMITS } from "@/lib/agents/limits";
import { storable } from "@/lib/agents/run-content";
import { getToolCatalog } from "@/lib/agents/tool-catalog";
import { claimRun, type RunClaim } from "@/lib/agents/usage-store";
import { modelRef } from "@/lib/ai/resolve";
import { STALE_GRACE_MS } from "@/lib/ai/usage-store";
import { type AgentRunMode, openAgentRunStatuses } from "@/lib/constants/agent-runs";
import { getEnv } from "@/lib/env";
import { eraseRunTree } from "@/lib/lgpd/agent-data";
import type {
  AgentRunDetail,
  AgentRunListItem,
  AgentRunOverrides,
  AgentRunPage,
  AgentRunsQuery,
  AgentRunStepView,
  AgentStepContent,
} from "@/lib/schemas/agent-runs";
import { notFound, TenantRuleError } from "@/lib/tenant/errors";

/**
 * O único leitor e escritor de `agent_run` e `agent_run_step` (fora a LGPD). O conteúdo entra mascarado e
 * cortado, nunca no modo `chat`, e **nunca depois de apagado**: a execução em curso segue só com números.
 */

const RUN_NOT_FOUND = "Execução não encontrada.";

/** `running` mais velha que o prazo é de um processo que morreu. */
const staleAfterSeconds = () => getEnv().AGENT_RUN_TIMEOUT_S + STALE_GRACE_MS / 1000;
const stale = () =>
  sql`${agentRun.startedAt} < now() - make_interval(secs => ${staleAfterSeconds()})`;

export type OpenedRun = { id: string; rootRunId: string; claim: RunClaim | null };

/**
 * Toma a vaga e abre o registro, em uma transação só: recusada a cota, não fica linha. As travas vêm na
 * ordem da remoção de membro (pessoa, vínculo): quem sai da equipe no meio não deixa execução nova para
 * trás.
 *
 * O limite de simultâneas é da pessoa em todas as organizações dela: daí o escopo de plataforma.
 */
export async function openRun(
  plan: RunPlan,
  { input, dryRun, monthlyLimit }: { input: string; dryRun: boolean; monthlyLimit: number | null },
): Promise<OpenedRun> {
  const { agent, authority, mode } = plan;
  const { tenantId, userId } = authority;
  const id = crypto.randomUUID();

  const claim = await withPlatformScope("execução de agente", async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`agent_run:${userId}`}, 0))`,
    );
    const [linked] = await tx
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.userId, userId), eq(member.organizationId, tenantId)))
      .for("share");
    if (!linked) throw agentError("AGENT_ACCESS_LOST");

    const [running] = await tx
      .select({ total: count() })
      .from(agentRun)
      .where(
        and(
          eq(agentRun.userId, userId),
          eq(agentRun.status, "running"),
          eq(agentRun.attended, true),
          eq(agentRun.depth, 0),
          sql`not (${stale()})`,
        ),
      );
    if ((running?.total ?? 0) >= AGENT_RUN_LIMITS.interactivePerPerson) {
      throw agentError("AGENT_BUSY");
    }

    let taken: RunClaim | null = null;
    if (monthlyLimit !== null) {
      taken = await claimRun(tx, tenantId, monthlyLimit);
      if (!taken) throw agentError("PLAN_LIMIT_REACHED");
    }

    await tx.insert(agentRun).values({
      id,
      tenantId,
      agentId: agent.id,
      agentName: agent.name,
      agentVersionId: agent.versionId,
      definitionHash: agent.definitionHash,
      examplesHash: plan.examplesHash,
      rootRunId: id,
      depth: plan.depth,
      mode,
      dryRun,
      attended: true,
      audience: agent.definition.audience,
      userId,
      modelRef: modelRef(plan.resolved.model),
      overrides: plan.overrides,
      status: "running",
      input: keepsContent(mode) ? storable(input, AGENT_RUN_LIMITS.input) : null,
      startedAt: sql`now()`,
    });

    return taken;
  });

  return { id, rootRunId: id, claim };
}

/** O texto da conversa mora em `ai_message`, privado da pessoa (A20). */
const keepsContent = (mode: AgentRunMode) => mode !== "chat";

export type RunTotals = {
  steps: number;
  toolCalls: number;
  writes: number;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: bigint | null;
};

export type RunRef = { id: string; tenantId: string; mode: AgentRunMode };

export type NewStep = Pick<AgentRunStepRow, "kind" | "status"> &
  Partial<
    Pick<
      AgentRunStepRow,
      | "toolName"
      | "toolCategory"
      | "errorCode"
      | "durationMs"
      | "inputTokens"
      | "outputTokens"
      | "costMicroUsd"
    >
  > & { seq: number; content: AgentStepContent };

/**
 * Grava um passo e os totais. O `update` trava a linha da execução: quem apaga o conteúdo ao mesmo tempo
 * ou vem antes (e o passo entra sem texto) ou depois (e o alcança). `open: false`: a execução já foi
 * encerrada por fora, e quem chama para. O passo fica mesmo assim, porque aconteceu.
 */
export async function addStep(
  run: RunRef,
  step: NewStep,
  totals: RunTotals,
): Promise<{ step: AgentRunStepView; open: boolean }> {
  return withTenant(run.tenantId, async (tx) => {
    const [row] = await tx
      .update(agentRun)
      .set(totals)
      .where(and(eq(agentRun.id, run.id), eq(agentRun.tenantId, run.tenantId)))
      .returning({ status: agentRun.status, prunedAt: agentRun.contentPrunedAt });
    if (!row) throw new Error("a execução do agente não existe mais");

    const content =
      row.prunedAt || !keepsContent(run.mode)
        ? null
        : Object.fromEntries(
            Object.entries(step.content).map(([key, text]) => [
              key,
              storable(text, key === "text" ? AGENT_RUN_LIMITS.storedText : undefined),
            ]),
          );
    const [saved] = await tx
      .insert(agentRunStep)
      .values({ ...step, content, tenantId: run.tenantId, runId: run.id })
      .returning();
    if (!saved) throw new Error("o passo do agente não foi gravado");

    return { step: stepView(saved), open: row.status === "running" };
  });
}

/** Fecha a execução uma vez. `false`: já estava fechada, e o primeiro desfecho vale. */
export async function finishRun(
  run: RunRef,
  {
    failure,
    output,
    totals,
    modelRef: ran,
  }: { failure: RunFailure | null; output: string; totals: RunTotals; modelRef?: string },
): Promise<boolean> {
  const text = keepsContent(run.mode) && output ? storable(output, AGENT_RUN_LIMITS.storedText) : null;
  const closed = await withTenant(run.tenantId, (tx) =>
    tx
      .update(agentRun)
      .set({
        ...totals,
        ...(ran && { modelRef: ran }),
        status: failure?.status ?? "succeeded",
        outcomeCode: failure?.code ?? null,
        output: sql`case when ${agentRun.contentPrunedAt} is null then ${text}::text end`,
        state: null,
        finishedAt: sql`now()`,
      })
      .where(
        and(
          eq(agentRun.id, run.id),
          eq(agentRun.tenantId, run.tenantId),
          eq(agentRun.status, "running"),
        ),
      )
      .returning({ id: agentRun.id }),
  );

  return closed.length === 1;
}

/** Pediram para parar, ou a execução já não está em curso (varrida, apagada)? */
export async function runCancelled(tenantId: string, runId: string): Promise<boolean> {
  const [row] = await withTenant(tenantId, (tx) =>
    tx
      .select({ status: agentRun.status, cancel: agentRun.cancelRequestedAt })
      .from(agentRun)
      .where(and(eq(agentRun.id, runId), eq(agentRun.tenantId, tenantId))),
  );

  return !row || row.cancel !== null || row.status !== "running";
}

/* Quem lê e o que lê (A41) */

export type RunViewer = { userId: string; tenantId: string; owner: boolean; manage: boolean };

/** A execução dos outros só existe para quem administra os agentes. */
const visibleTo = ({ userId, tenantId, owner, manage }: RunViewer): SQL =>
  and(
    eq(agentRun.tenantId, tenantId),
    owner || manage ? undefined : eq(agentRun.userId, userId),
  ) as SQL;

const isMine = (row: Pick<AgentRunRow, "userId">, viewer: RunViewer) =>
  row.userId !== null && row.userId === viewer.userId;

async function findVisible(tx: Tx, viewer: RunViewer, runId: string) {
  const [row] = await tx
    .select()
    .from(agentRun)
    .where(and(eq(agentRun.id, runId), visibleTo(viewer)));
  if (!row) throw notFound(RUN_NOT_FOUND);

  return row;
}

/** A versão da execução, sempre da mesma organização. */
const ofRun = () =>
  and(
    eq(agentVersion.id, agentRun.agentVersionId),
    eq(agentVersion.tenantId, agentRun.tenantId),
  );

const PAGE = 30;

const cursorOf = ({ createdAt, id }: { createdAt: Date; id: string }) =>
  `${createdAt.toISOString()}_${id}`;

/** A lista nunca traz conteúdo, nem para o dono. */
export async function listRuns(viewer: RunViewer, query: AgentRunsQuery): Promise<AgentRunPage> {
  const [at, lastId] = query.cursor?.split("_") ?? [];
  // O cursor tem milissegundos, e o banco, microssegundos: a comparação é na precisão do cursor.
  const createdMs = sql`date_trunc('milliseconds', ${agentRun.createdAt})`;
  const rows = await withTenant(viewer.tenantId, (tx) =>
    tx
      .select({ run: agentRun, userName: user.name, version: agentVersion.number })
      .from(agentRun)
      .leftJoin(user, eq(user.id, agentRun.userId))
      .leftJoin(agentVersion, ofRun())
      .where(
        and(
          visibleTo(viewer),
          query.agentId ? eq(agentRun.agentId, query.agentId) : undefined,
          query.mode ? eq(agentRun.mode, query.mode) : undefined,
          query.status ? eq(agentRun.status, query.status) : undefined,
          query.mine === "true" ? eq(agentRun.userId, viewer.userId) : undefined,
          at && lastId
            ? sql`(${createdMs}, ${agentRun.id}) < (${at}::timestamptz, ${lastId}::uuid)`
            : undefined,
        ),
      )
      .orderBy(desc(createdMs), desc(agentRun.id))
      .limit(PAGE + 1),
  );
  const kept = rows.slice(0, PAGE);
  const last = kept.at(-1);

  return {
    runs: kept.map(({ run, userName, version }) => listItem(run, userName, version, viewer)),
    nextCursor: rows.length > PAGE && last ? cursorOf(last.run) : null,
  };
}

export async function readRun(viewer: RunViewer, runId: string): Promise<AgentRunDetail> {
  return withTenant(viewer.tenantId, async (tx) => {
    const run = await findVisible(tx, viewer, runId);
    const readable = isMine(run, viewer) || viewer.owner;
    const steps = await tx
      .select()
      .from(agentRunStep)
      .where(and(eq(agentRunStep.runId, run.id), eq(agentRunStep.tenantId, viewer.tenantId)))
      .orderBy(asc(agentRunStep.seq));
    const [person] = run.userId
      ? await tx.select({ name: user.name }).from(user).where(eq(user.id, run.userId))
      : [];
    const [version] = run.agentVersionId
      ? await tx
          .select({ number: agentVersion.number })
          .from(agentRun)
          .innerJoin(agentVersion, ofRun())
          .where(eq(agentRun.id, run.id))
      : [];

    return {
      ...listItem(run, person?.name ?? null, version?.number ?? null, viewer),
      audience: run.audience,
      overrides: run.overrides as AgentRunOverrides | null,
      input: readable ? run.input : null,
      output: readable ? run.output : null,
      timeline: steps.map((step) => ({
        ...stepView(step),
        ...(!readable && { content: null }),
      })),
      contentHidden: !readable,
      contentPrunedAt: run.contentPrunedAt?.toISOString() ?? null,
      canErase: readable && run.contentPrunedAt === null && !isOpen(run.status),
    };
  });
}

const isOpen = (status: AgentRunRow["status"]) =>
  (openAgentRunStatuses as readonly string[]).includes(status);

/** Marca o pedido na raiz: a árvore inteira para. Devolve o id da raiz; execução já encerrada, `null`. */
export async function requestCancel(viewer: RunViewer, runId: string): Promise<string | null> {
  return withTenant(viewer.tenantId, async (tx) => {
    const { rootRunId } = await findVisible(tx, viewer, runId);
    const marked = await tx
      .update(agentRun)
      .set({ cancelRequestedAt: sql`coalesce(${agentRun.cancelRequestedAt}, now())` })
      .where(
        and(
          eq(agentRun.id, rootRunId),
          eq(agentRun.tenantId, viewer.tenantId),
          eq(agentRun.status, "running"),
        ),
      )
      .returning({ id: agentRun.id });

    return marked.length === 1 ? rootRunId : null;
  });
}

/** "Apagar conteúdo agora": a pessoa da execução ou o proprietário. */
export async function eraseRunContent(viewer: RunViewer, runId: string) {
  await withTenant(viewer.tenantId, async (tx) => {
    const run = await findVisible(tx, viewer, runId);
    if (!isMine(run, viewer) && !viewer.owner) {
      throw new TenantRuleError(
        403,
        "PERMISSION_DENIED",
        "Só quem rodou a execução ou o proprietário pode apagar o conteúdo dela.",
      );
    }
    const tree = await tx
      .select({ status: agentRun.status })
      .from(agentRun)
      .where(and(eq(agentRun.tenantId, viewer.tenantId), eq(agentRun.rootRunId, run.rootRunId)))
      .for("update");
    if (tree.some(({ status }) => isOpen(status))) throw agentError("AGENT_RUN_OPEN");

    await eraseRunTree(tx, viewer.tenantId, run.rootRunId);
  });
}

/** Execução de um processo que morreu: fecha como interrompida. A vaga do mês não volta. */
export async function closeStaleRuns(): Promise<number> {
  const rows = await withPlatformScope("execuções de agente abandonadas", (tx) =>
    tx
      .update(agentRun)
      .set({
        status: "interrupted",
        outcomeCode: "AGENT_INTERRUPTED",
        state: null,
        finishedAt: sql`now()`,
      })
      .where(and(eq(agentRun.status, "running"), stale()))
      .returning({ id: agentRun.id }),
  );

  return rows.length;
}

const dollars = (cost: bigint | null) => (cost === null ? null : Number(cost));

const listItem = (
  run: AgentRunRow,
  userName: string | null,
  versionNumber: number | null,
  viewer: RunViewer,
): AgentRunListItem => ({
  id: run.id,
  agentId: run.agentId,
  agentName: run.agentName,
  mode: run.mode,
  dryRun: run.dryRun,
  status: run.status,
  outcomeCode: run.outcomeCode,
  userName,
  mine: isMine(run, viewer),
  versionNumber,
  modelRef: run.modelRef,
  steps: run.steps,
  toolCalls: run.toolCalls,
  inputTokens: run.inputTokens,
  outputTokens: run.outputTokens,
  costMicroUsd: dollars(run.costMicroUsd),
  createdAt: run.createdAt.toISOString(),
  finishedAt: run.finishedAt?.toISOString() ?? null,
});

/** Lista branca: `pending_args` e os ids do núcleo não saem por aqui. */
const stepView = (step: AgentRunStepRow): AgentRunStepView => ({
  seq: step.seq,
  kind: step.kind,
  toolName: step.toolName,
  toolTitle: getToolCatalog().tools.find((tool) => tool.name === step.toolName)?.title ?? null,
  toolCategory: step.toolCategory,
  status: step.status,
  errorCode: step.errorCode,
  durationMs: step.durationMs,
  inputTokens: step.inputTokens,
  outputTokens: step.outputTokens,
  costMicroUsd: dollars(step.costMicroUsd),
  content: step.content as AgentStepContent | null,
});
