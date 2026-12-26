import { logError } from "@/api/log";
import type { RunPlan } from "@/lib/agents/compose";
import {
  type AgentErrorCode,
  agentError,
  failureFrom,
  failureOf,
  type RunFailure,
  stopCauseOf,
} from "@/lib/agents/errors";
import { AGENT_RUN_LIMITS } from "@/lib/agents/limits";
import { principalOf } from "@/lib/agents/principal";
import { assertMonthlyBudget, recheckRun } from "@/lib/agents/recheck";
import {
  addStep,
  finishRun,
  type NewStep,
  type OpenedRun,
  openRun,
  type RunRef,
  type RunTotals,
} from "@/lib/agents/run-store";
import { registerTree, RunTree, unregisterTree } from "@/lib/agents/tree";
import { loadAgentLimits, releaseRun } from "@/lib/agents/usage-store";
import { assertDailyBudget } from "@/lib/ai/budget";
import { AiError, releasesMessage } from "@/lib/ai/errors";
import { type ModelCall, type ModelStream, type StreamModelInput, streamModel } from "@/lib/ai/run";
import { type AdapterCall, toAiSdkTools, toolStops } from "@/lib/ai/tool-adapter";
import type { AgentStepStatus } from "@/lib/constants/agent-runs";
import type { AgentRunEvent, AgentRunSummary } from "@/lib/schemas/agent-runs";
import type { ToolEnv } from "@/lib/tools/registry";
import type { Outcome } from "@/lib/tools/types";

/**
 * O executor: do plano pronto ao desfecho gravado (`spec-execucao.md`, "O laço"). Nenhuma transação fica
 * aberta enquanto o modelo ou uma ferramenta trabalha.
 *
 * A execução não depende de quem lê o stream: fechar a página não a para. Parar é outro pedido.
 */

/** De quanto em quanto tempo o que autorizou a execução é relido, além de antes de cada passo. */
const POLL_MS = 2_000;

export type RunInput = {
  text: string;
  /** A conversa de teste, sem a mensagem de agora. */
  history?: ReadonlyArray<{ role: "user" | "assistant"; text: string }>;
};

export type RunHandle = {
  runId: string;
  events: ReadableStream<AgentRunEvent>;
  /** Resolve em todo desfecho, depois de gravar. Nunca rejeita. */
  done: Promise<AgentRunSummary>;
};

/**
 * Confere o dinheiro, toma a vaga e começa. Lança antes de escrever qualquer coisa quando não há saldo; e
 * depois, com o registro fechado e a vaga devolvida se couber, quando o modelo nem começou.
 */
export async function startRun(plan: RunPlan, input: RunInput): Promise<RunHandle> {
  const { tenantId } = plan.authority;
  const platformPays = plan.resolved.key.origin === "platform";
  let monthlyLimit: number | null = null;

  // Com a chave da organização quem paga é ela: nem cota nem teto em dinheiro.
  if (platformPays) {
    await assertDailyBudget(tenantId);
    await assertMonthlyBudget(tenantId, plan.live.setting);
    monthlyLimit = (await loadAgentLimits(tenantId)).agent_runs_month;
  }

  // Só o modo real, que é da AG3, deixaria de simular.
  const run = await openRun(plan, { input: input.text, dryRun: true, monthlyLimit });

  return new Execution(plan, input, run, platformPays).start();
}

class Execution {
  private readonly tree: RunTree;
  private readonly ref: RunRef;
  private readonly startedAt = Date.now();
  private readonly poll: NodeJS.Timeout;
  private readonly totals: RunTotals = {
    steps: 0,
    toolCalls: 0,
    writes: 0,
    inputTokens: 0,
    outputTokens: 0,
    costMicroUsd: 0n,
  };
  private seq = 0;
  /** O texto do passo em curso; no fim, a resposta (ou o que deu para escrever antes do corte). */
  private answer = "";
  private firstTokenMs: number | null = null;
  /** Ferramenta em curso: o desfecho espera o registro dela. */
  private toolRunning: Promise<unknown> = Promise.resolve();
  private reader: ReadableStreamDefaultController<AgentRunEvent> | null = null;
  private checking: Promise<unknown> | null = null;

  constructor(
    private readonly plan: RunPlan,
    private readonly input: RunInput,
    private readonly run: OpenedRun,
    private readonly platformPays: boolean,
  ) {
    const { limits, authority, mode } = plan;
    this.ref = { id: run.id, tenantId: authority.tenantId, mode };
    this.tree = new RunTree(run.rootRunId, {
      timeoutS: limits.timeoutS,
      budgetMicroUsd: platformPays ? limits.budgetMicroUsd : null,
    });
    registerTree(this.tree);
    this.poll = setInterval(() => void this.glance(), POLL_MS);
    this.poll.unref();
  }

  async start(): Promise<RunHandle> {
    let running: ModelStream;
    try {
      running = await streamModel(this.request());
    } catch (error) {
      if (!(error instanceof AiError)) logError("Falha ao começar a execução do agente", error);
      const failure = this.tree.cause ? failureOf(this.tree.cause) : failureFrom(error);
      await this.finish(failure);
      if (this.tree.cause ? this.oursBeforeStart() : releasesMessage(error)) await this.giveBack();
      throw this.tree.cause ? agentError(this.tree.cause) : error;
    }

    // Parou antes da primeira chamada: responde o código HTTP certo, e não um stream vazio.
    if (this.tree.cause && this.totals.steps === 0) {
      await running.stream.cancel().catch(() => {});
      await running.done;
      await this.finish(failureOf(this.tree.cause));
      if (this.oursBeforeStart()) await this.giveBack();
      throw agentError(this.tree.cause);
    }

    const events = new ReadableStream<AgentRunEvent>({
      start: (controller) => {
        this.reader = controller;
      },
      // Quem lia saiu. A execução segue.
      cancel: () => {
        this.reader = null;
      },
    });
    const { label, fallback } = running.model;
    this.emit({ type: "start", runId: this.run.id, modelLabel: label, fallback });

    return { runId: this.run.id, events, done: this.pump(running) };
  }

  /** Falha do Bizu sem nenhuma chamada paga: a vaga volta. */
  private oursBeforeStart() {
    const ours: AgentErrorCode[] = ["AGENT_CHECK_FAILED", "AGENT_RECORD_FAILED"];
    return this.totals.steps === 0 && this.tree.cause !== null && ours.includes(this.tree.cause);
  }

  private request(): StreamModelInput {
    const { plan, input, tree } = this;
    const { mode, resolved, limits, tools } = plan;

    return {
      // O gasto no chat é do chat (AG5).
      purpose: mode === "playground" || mode === "eval" ? mode : "agent",
      actor: { userId: plan.authority.userId },
      runId: this.run.id,
      resolved,
      instructions: plan.instructions,
      messages: [...(input.history ?? []), { role: "user" as const, text: input.text }].map(
        ({ role, text }) => ({ role, content: text }),
      ),
      ...(tools.length > 0 && {
        tools: toAiSdkTools(tools, {
          env: () => this.toolEnv(),
          maxCalls: AGENT_RUN_LIMITS.toolCalls,
          maxWrites: AGENT_RUN_LIMITS.writes,
          maxOutputBytes: AGENT_RUN_LIMITS.toolOutputBytes,
          onCall: (call) => this.onTool(call),
        }),
      }),
      // As 32 chamadas não param o laço: o passo seguinte é que só responde (`beforeStep`).
      stopWhen: toolStops(Number.POSITIVE_INFINITY, limits.maxSteps),
      params: plan.params,
      limits: { budgetMicroUsd: limits.budgetMicroUsd, timeoutS: limits.timeoutS },
      // Em fila: duas ferramentas juntas passariam as duas pela mesma conferência.
      toolCallConcurrency: 1,
      abortSignal: tree.signal,
      beforeStep: async ({ number }) => {
        await this.recheck();
        return {
          finalAnswer:
            number + 1 >= limits.maxSteps || this.totals.toolCalls >= AGENT_RUN_LIMITS.toolCalls,
        };
      },
      onCallEnd: (call) => this.onModel(call),
    };
  }

  // --- Conferência -------------------------------------------------------------------------------

  /** `null`: não vale mais, e a árvore já parou com a causa. */
  private async recheck() {
    const { plan, tree } = this;
    try {
      return await recheckRun({
        runId: this.run.id,
        authority: plan.authority,
        definition: plan.agent.definition,
        depth: plan.depth,
        tools: plan.tools,
        tree,
        platformPays: this.platformPays,
      });
    } catch (error) {
      const cause = stopCauseOf(error);
      if (cause === "AGENT_CHECK_FAILED") logError("Falha ao conferir a execução do agente", error);
      tree.stop(cause);
      return null;
    }
  }

  private async toolEnv(): Promise<ToolEnv | null> {
    const access = await this.recheck();
    if (!access) return null;
    const { plan, run } = this;

    return {
      access,
      principal: principalOf({
        id: run.id,
        rootRunId: run.rootRunId,
        userId: plan.authority.userId,
        tenantId: plan.authority.tenantId,
        agentName: plan.agent.name,
        dryRun: true,
        definition: plan.agent.definition,
      }),
    };
  }

  /** Entre os passos, enquanto o modelo escreve. Uma conferência por vez. */
  private glance() {
    this.checking ??= this.recheck().finally(() => {
      this.checking = null;
    });
  }

  // --- Registro ----------------------------------------------------------------------------------

  private async onModel({ text, tokens, costMicroUsd, totals }: ModelCall) {
    this.totals.steps = totals.steps;
    this.totals.inputTokens = totals.tokens.input;
    this.totals.outputTokens = totals.tokens.output;
    this.totals.costMicroUsd = totals.costMicroUsd;
    this.tree.report(this.run.id, totals.costMicroUsd);

    await this.record({
      kind: "model",
      status: "ok",
      inputTokens: tokens.input,
      outputTokens: tokens.output,
      costMicroUsd,
      content: text ? { text } : {},
    });
  }

  private onTool({ tool, args, outcome, text, durationMs }: AdapterCall): Promise<void> {
    this.totals.toolCalls += 1;
    if (tool.category !== "read") this.totals.writes += 1;

    const recorded = this.record({
      kind: "tool",
      status: stepStatus(outcome),
      toolName: tool.name,
      toolCategory: tool.category,
      errorCode: outcome.kind === "ok" ? null : outcome.code,
      durationMs,
      content: { args: JSON.stringify(args ?? {}), result: text },
    });
    this.toolRunning = recorded;
    return recorded;
  }

  /** Sem registro não há execução: a falha ao gravar para a árvore. */
  private async record(step: Omit<NewStep, "seq">) {
    this.seq += 1;
    try {
      const saved = await addStep(this.ref, { ...step, seq: this.seq }, this.totals);
      this.emit({ type: "step", step: saved.step });
      if (!saved.open) this.tree.stop("AGENT_INTERRUPTED");
    } catch (error) {
      logError("Falha ao gravar o passo do agente", error);
      this.tree.stop("AGENT_RECORD_FAILED");
    }
  }

  // --- Leitura e fim -----------------------------------------------------------------------------

  private async pump(running: ModelStream): Promise<AgentRunSummary> {
    const titles = new Map(this.plan.tools.map(({ name, title }) => [name, title]));
    try {
      for await (const part of running.stream) {
        if (part.type === "start-step") {
          this.answer = "";
        } else if (part.type === "text-delta" && part.text) {
          this.answer += part.text;
          this.firstTokenMs ??= Date.now() - this.startedAt;
          this.emit({ type: "text", delta: part.text });
        } else if (part.type === "tool-call") {
          this.emit({ type: "tool", name: part.toolName, title: titles.get(part.toolName) ?? part.toolName });
        }
      }
    } catch (error) {
      logError("Falha ao ler a resposta do agente", error);
      this.tree.stop("AGENT_INTERRUPTED");
    }

    const { outcome, errorCode, totals } = await running.done;
    await this.toolRunning;
    // A chamada cortada no meio também custa: o total do turno já a estima.
    this.totals.inputTokens = totals.tokens.input;
    this.totals.outputTokens = totals.tokens.output;
    this.totals.costMicroUsd = totals.costMicroUsd;

    const { provider, modelId } = running.model;
    const summary = await this.finish(
      this.failure(outcome === "ok" ? null : (errorCode ?? "stopped")),
      `${provider}:${modelId}`,
    );
    this.emit({ type: "end", run: summary });
    this.reader?.close();
    this.reader = null;

    return summary;
  }

  /** A causa da árvore vem antes do que o modelo relatou: o corte dela chega lá só como "parado". */
  private failure(code: string | null): RunFailure | null {
    if (this.tree.cause) return failureOf(this.tree.cause);
    if (code === "stopped") return failureOf("AGENT_STOPPED");
    // O mesmo código serve ao teto da execução e ao do dia; o motivo que a pessoa lê é outro.
    if (code === "AI_BUDGET_REACHED" && this.tree.remainingMicroUsd === 0n) {
      return failureOf("AGENT_BUDGET_REACHED");
    }
    if (code) return failureFrom(new AiError(code as AiError["aiCode"]));

    return this.answer.trim() ? null : failureOf("AGENT_EMPTY_ANSWER");
  }

  private async finish(failure: RunFailure | null, ran?: string): Promise<AgentRunSummary> {
    clearInterval(this.poll);
    unregisterTree(this.tree);

    try {
      await finishRun(this.ref, {
        failure,
        output: this.answer,
        totals: this.totals,
        modelRef: ran,
      });
    } catch (error) {
      // A varredura fecha a linha que ficou aberta (`agent.sweep`).
      logError("Falha ao encerrar a execução do agente", error);
    }

    const { steps, toolCalls, inputTokens, outputTokens, costMicroUsd } = this.totals;
    return {
      runId: this.run.id,
      status: failure?.status ?? "succeeded",
      outcomeCode: failure?.code ?? null,
      message: failure?.message ?? null,
      steps,
      toolCalls,
      inputTokens,
      outputTokens,
      costMicroUsd: costMicroUsd === null ? null : Number(costMicroUsd),
      durationMs: Date.now() - this.startedAt,
      firstTokenMs: this.firstTokenMs,
    };
  }

  private async giveBack() {
    if (!this.run.claim) return;
    await releaseRun(this.run.claim).catch((error: unknown) =>
      logError("Falha ao devolver a execução do mês", error),
    );
  }

  private emit(event: AgentRunEvent) {
    try {
      this.reader?.enqueue(event);
    } catch {
      this.reader = null;
    }
  }
}

const stepStatus = (outcome: Outcome): AgentStepStatus =>
  outcome.kind !== "ok" && outcome.code === "simulado" ? "simulated" : outcome.kind;
