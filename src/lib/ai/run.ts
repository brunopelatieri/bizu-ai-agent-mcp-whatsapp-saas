import { createHash } from "node:crypto";
import {
  embedMany,
  isStepCount,
  type ModelMessage,
  type StepResult,
  type StopCondition,
  streamText,
  type TextStreamPart,
  type ToolSet,
} from "ai";
import { logError } from "@/api/log";
import { assertDailyBudget, dailyBudgetReached, turnCeiling } from "@/lib/ai/budget";
import type {
  AiCapability,
  AiOutcome,
  AiPurpose,
  AiUsageKind,
  ReasoningLevel,
} from "@/lib/ai/constants";
import { AiError, type AiErrorCode, readFailure } from "@/lib/ai/errors";
import { type AiKey, markKeyInvalid } from "@/lib/ai/keys";
import { resolveEmbedding, resolveFallback } from "@/lib/ai/resolve";
import type { EmbeddingKind, ResolvedEmbedding, ResolvedModel } from "@/lib/ai/types";
import {
  addStep,
  byteLength,
  bytesPerToken,
  emptyTotals,
  estimateCost,
  estimatedTokens,
  readTokens,
  type StepCost,
  type TokenUsage,
  tokensFromBytes,
  type UsageTotals,
} from "@/lib/ai/usage";
import {
  type AiActor,
  closeUsage,
  openUsage,
  saveUsageProgress,
  type UsageProgress,
} from "@/lib/ai/usage-store";
import { getEnv } from "@/lib/env";

/**
 * `streamModel`, `generateModel` e `embedModel`: o **único** caminho até um provedor de IA. Os dois
 * primeiros cuidam de nova tentativa e reserva, tradução de erro, tempo limite, medição e tetos; quem chama não repete nada
 * disso. Quem chama decide antes: feature, permissão, vaga do mês.
 *
 * Nada do provedor sai daqui: nem o texto do erro, nem o corpo do pedido, nem para o log.
 */

// Os avisos do AI SDK vão ao console com pedaços do pedido. O módulo não os usa.
(globalThis as { AI_SDK_LOG_WARNINGS?: boolean }).AI_SDK_LOG_WARNINGS = false;

export type StreamPart = TextStreamPart<ToolSet>;
type Step = StepResult<ToolSet>;
export type ModelStep = Step;
type Stop = StopCondition<ToolSet>;

export type StreamModelInput = {
  purpose: AiPurpose;
  /** `message` (padrão) ou `continue`, a continuação depois de um clique. */
  kind?: AiUsageKind;
  actor: AiActor;
  threadId?: string | null;
  runId?: string | null;
  /** A linha de uso que quem chama já abriu. Se `streamModel` lançar antes de usá-la, quem fecha é ele. */
  usageId?: string;
  /** De `resolveModel`: traz também a superfície e a organização. */
  resolved: ResolvedModel;
  instructions: string;
  messages: ModelMessage[];
  /**
   * Há arquivos em `messages`: o que eles custam de entrada (os bytes não passam pela régua de texto)
   * e o que o modelo precisa saber receber. Sem isso, o reserva não entra.
   */
  attachments?: { tokens: number; requires: readonly AiCapability[] };
  tools?: ToolSet;
  /** Padrão: `isStepCount(AI_MAX_STEPS)`. Sem parada nenhuma o AI SDK termina no primeiro passo. */
  stopWhen?: Stop[];
  abortSignal: AbortSignal;
  /** Aguardado antes do próximo passo. Se lançar, o turno termina em `AI_ERROR`. */
  onStepEnd?(step: ModelStep): Promise<void>;
  /** Ajustes do pedido. A saída continua cortada pelo teto da instalação e pelo do modelo. */
  params?: { temperature?: number; maxOutputTokens?: number; reasoning?: ReasoningLevel };
  /**
   * Tetos de uma execução, no lugar dos do turno do chat. O de dinheiro só vale com a chave da
   * plataforma. Com eles, o pedido que não cabe na janela do modelo é recusado antes de sair: há
   * provedor que corta o excesso sem avisar.
   */
  limits?: { budgetMicroUsd: bigint; timeoutS: number };
  /** Ferramentas ao mesmo tempo em um passo. Padrão: todas. */
  toolCallConcurrency?: number;
  /**
   * Aguardado antes de **cada** chamada ao modelo, inclusive a primeira. `finalAnswer`: este passo não
   * chama ferramenta, só responde. Para não seguir, quem chama aborta o próprio sinal; se lançar, o
   * turno termina em `AI_ERROR`.
   */
  beforeStep?(step: { number: number }): Promise<{ finalAnswer: boolean }>;
  /**
   * Aguardado ao fim de cada chamada ao modelo, **antes** das ferramentas dela: uma parada no meio das
   * ferramentas não perde a chamada já paga. Se lançar, o turno termina em `AI_ERROR`.
   */
  onCallEnd?(call: ModelCall): Promise<void>;
};

/** Uma chamada ao modelo que terminou. Sem raciocínio e sem nada do provedor. */
export type ModelCall = {
  text: string;
  tokens: TokenUsage;
  costMicroUsd: bigint | null;
  /** A soma do turno, com esta chamada dentro. */
  totals: UsageTotals;
};

export type ModelRan = {
  id: string;
  label: string;
  provider: string;
  modelId: string;
  /** Rodou o reserva? A interface avisa. */
  fallback: boolean;
};

export type TurnResult = {
  outcome: Exclude<AiOutcome, "running">;
  errorCode: AiErrorCode | null;
  totals: UsageTotals;
  model: ModelRan;
};

export type ModelStream = {
  /** Linha de `ai_usage` do turno. */
  usageId: string;
  model: ModelRan;
  /** As partes do AI SDK. A de erro traz sempre um `AiError`, nunca o erro do provedor. */
  stream: ReadableStream<StreamPart>;
  /** Resolve em **todo** desfecho, depois de fechar o uso. Nunca rejeita. */
  done: Promise<TurnResult>;
};

export type RunDeps = {
  assertDailyBudget(tenantId: string | null): Promise<void>;
  dailyBudgetReached(tenantId: string | null, options: { fresh: boolean }): Promise<boolean>;
  openUsage: typeof openUsage;
  saveUsageProgress: typeof saveUsageProgress;
  closeUsage: typeof closeUsage;
  resolveFallback(resolved: ResolvedModel): Promise<ResolvedModel | null>;
  markKeyInvalid: typeof markKeyInvalid;
};

const realDeps: RunDeps = {
  assertDailyBudget,
  dailyBudgetReached,
  openUsage,
  saveUsageProgress,
  closeUsage,
  resolveFallback,
  markKeyInvalid,
};

/** Partes de controle: chegam antes de o modelo dizer qualquer coisa. */
const CONTROL_PARTS: ReadonlySet<string> = new Set([
  "start",
  "start-step",
  "reset-step",
  "raw",
  "ping",
]);

/** Desfechos esperados: não são falha da plataforma e não poluem o log. */
const QUIET_CODES: ReadonlySet<AiErrorCode> = new Set(["AI_REFUSED", "AI_CONTEXT_TOO_LONG"]);

/**
 * O teste confirmou a recusa. A chave da organização fica marcada, e os próximos turnos param antes do
 * provedor; se a marca falhar, o turno seguinte descobre de novo. A da plataforma é assunto do log.
 */
async function refusedKey(key: AiKey, mark: typeof markKeyInvalid): Promise<AiErrorCode> {
  if (key.origin !== "tenant") return "AI_NO_KEY";

  await mark(key).catch((error) => logError("Falha ao marcar a chave de IA recusada", error));
  return "AI_KEY_INVALID";
}

/** Hash do id da organização, para separar o uso no painel do provedor sem dizer quem é. */
const tenantTag = (tenantId: string | null) =>
  tenantId && createHash("sha256").update(`bizu:${tenantId}`).digest("hex").slice(0, 32);

/** A mensagem que destrava a continuação vazia (AC0, "Raciocínio na continuação"). */
const NUDGE: ModelMessage = { role: "user", content: "confirmei" };

type Call = {
  reader: ReadableStreamDefaultReader<StreamPart>;
  steps: PromiseLike<Step[]>;
  /** Abandona a chamada: aborta o provedor e ignora o que ainda chegar dela. */
  discard(): void;
};

type Opening = { call: Call; buffered: StreamPart[] } | { failed: AiErrorCode } | "ended";

class Turn {
  readonly done: Promise<TurnResult>;
  private readonly resolveDone: (result: TurnResult) => void;
  private readonly interrupted: Promise<"ended">;
  private readonly markInterrupted: () => void;
  private readonly provider = new AbortController();
  private readonly startedAt = Date.now();
  private readonly env = getEnv();

  private current: ResolvedModel;
  private usedFallback = false;
  private usageId = "";
  private totals = emptyTotals();
  private firstTokenMs: number | null = null;
  /** Chamada ao modelo em curso: se for cortada, o uso dela não é informado e sai por estimativa. */
  private inFlight: { inputTokens: number; receivedBytes: number } | null = null;
  private lastStepTokens = 0;
  private progressLost = false;
  /** Por que `stopWhen` parou o laço, quando não foi quem chamou. */
  private stopCause: AiErrorCode | null = null;
  private stepSaidSomething = false;
  private nudged = false;
  private closing: Promise<void> | null = null;
  private lastPart: StreamPart | null = null;
  private timer: NodeJS.Timeout | undefined;
  private readonly onAbort = () => this.interrupt("stopped", null);

  constructor(
    private readonly input: StreamModelInput,
    private readonly deps: RunDeps,
  ) {
    this.current = input.resolved;

    let settle: (result: TurnResult) => void = () => {};
    this.done = new Promise((resolve) => {
      settle = resolve;
    });
    this.resolveDone = settle;

    let mark = () => {};
    this.interrupted = new Promise((resolve) => {
      mark = () => resolve("ended");
    });
    this.markInterrupted = mark;
  }

  private get tenantId() {
    return this.input.resolved.tenantId;
  }

  private get platformPays() {
    return this.current.key.origin === "platform";
  }

  /** O teto em dinheiro: o da execução, ou o do turno do chat. */
  private get ceiling() {
    return this.input.limits?.budgetMicroUsd ?? turnCeiling();
  }

  private get maxOutputTokens() {
    const asked = this.input.params?.maxOutputTokens ?? Number.POSITIVE_INFINITY;
    return Math.min(asked, this.env.AI_MAX_OUTPUT_TOKENS, this.current.model.maxOutputTokens);
  }

  private get model(): ModelRan {
    const { id, label, provider, modelId } = this.current.model;
    return { id, label, provider, modelId, fallback: this.usedFallback };
  }

  private get progress(): UsageProgress {
    const { provider, modelId } = this.current.model;
    return { provider, modelId, totals: this.totals };
  }

  async start(): Promise<ModelStream> {
    const { input } = this;
    if (this.platformPays) await this.deps.assertDailyBudget(this.tenantId);

    try {
      // Antes de qualquer chamada: turno sem linha aberta é custo sem medida.
      this.usageId = input.usageId ?? await this.deps.openUsage({
        tenantId: this.tenantId,
        actor: input.actor,
        purpose: input.purpose,
        surface: input.resolved.surface,
        kind: input.kind ?? "message",
        threadId: input.threadId ?? null,
        runId: input.runId ?? null,
        provider: this.current.model.provider,
        modelId: this.current.model.modelId,
        keyOrigin: this.current.key.origin,
      });
    } catch (error) {
      logError("Falha ao abrir o uso de IA", error);
      throw new AiError("AI_ERROR");
    }

    // Um prazo só para todas as tentativas, a troca de modelo e a repetição.
    this.timer = setTimeout(
      () => this.interrupt("timeout", "AI_TIMEOUT"),
      (input.limits?.timeoutS ?? this.env.AI_TURN_TIMEOUT_S) * 1000,
    );
    if (input.abortSignal.aborted) this.onAbort();
    else input.abortSignal.addEventListener("abort", this.onAbort, { once: true });

    const opening = await this.open();

    if (opening === "ended") {
      await this.closing;
      const part = this.lastPart as StreamPart | null;
      if (part?.type === "error") throw new AiError((part.error as AiError).aiCode);
      return this.result(this.streamOf(null, []));
    }
    if ("failed" in opening) {
      await this.end("error", opening.failed);
      throw new AiError(opening.failed);
    }

    return this.result(this.streamOf(opening.call, opening.buffered));
  }

  private result(stream: ReadableStream<StreamPart>): ModelStream {
    return { usageId: this.usageId, model: this.model, stream, done: this.done };
  }

  // --- Abertura: até o primeiro pedaço -----------------------------------------------------------

  /** O mesmo modelo duas vezes e o reserva uma, só quando o erro é de indisponibilidade. */
  private async open(): Promise<Opening> {
    let outcome = await this.tryOpen();
    if (!isUnavailable(outcome)) return outcome;

    outcome = await this.tryOpen();
    if (!isUnavailable(outcome)) return outcome;

    const fallback = await this.deps.resolveFallback(this.input.resolved).catch((error) => {
      logError("Falha ao ler o modelo reserva", error);
      return null;
    });
    const needs: AiCapability[] = [...(this.input.attachments?.requires ?? [])];
    // As instruções dizem o que dá para consultar, e o histórico traz chamadas: sem `tools`, ele inventaria.
    if (this.offersTools(this.input.resolved)) needs.push("tools");
    if (!fallback || !needs.every((need) => fallback.model.capabilities.includes(need))) {
      return outcome;
    }

    this.current = fallback;
    this.usedFallback = true;
    return this.tryOpen();
  }

  private offersTools({ model }: ResolvedModel) {
    return model.capabilities.includes("tools") && Object.keys(this.input.tools ?? {}).length > 0;
  }

  private async tryOpen(): Promise<Opening> {
    if (this.closing) return "ended";

    let call: Call;
    try {
      call = this.call(this.input.messages, []);
    } catch (error) {
      return { failed: await this.translate(error) };
    }

    const buffered: StreamPart[] = [];
    for (;;) {
      const next = await this.read(call);
      if (next === "ended") return "ended";

      const failure = "failure" in next ? next.failure : errorOf(next.part);
      if (failure) {
        // Falhou antes de dizer qualquer coisa: esta tentativa não tem custo a contar.
        this.inFlight = null;
        call.discard();
        const failed = await this.translate(failure.error);
        return this.closing ? "ended" : { failed };
      }

      const { part } = next as { part: StreamPart };
      if (part.type === "abort") {
        await this.end("stopped", null);
        return "ended";
      }

      buffered.push(part);
      if (CONTROL_PARTS.has(part.type)) continue;

      this.firstTokenMs = Date.now() - this.startedAt;
      return { call, buffered };
    }
  }

  /** Uma chamada a `streamText`. É o único lugar do projeto que abre a chave. */
  private call(messages: ModelMessage[], priorSteps: Step[]): Call {
    const { input, env } = this;
    const { model, provider, key } = this.current;
    const hasTools = this.offersTools(this.current);
    const mark = model.capabilities.includes("prompt_cache") ? provider.cacheMark : undefined;
    const stops = input.stopWhen ?? [isStepCount(env.AI_MAX_STEPS)];
    const own = new AbortController();
    let discarded = false;
    const live = () => !discarded && !this.closing;

    const result = streamText({
      model: provider.createModel({ apiKey: key.reveal(), modelId: model.modelId }),
      instructions: mark
        ? { role: "system", content: input.instructions, providerOptions: mark }
        : input.instructions,
      messages,
      ...(hasTools && { tools: input.tools }),
      providerOptions: provider.requestOptions({
        model,
        hasTools,
        tenantTag: tenantTag(this.tenantId),
        reasoning: input.params?.reasoning,
      }),
      maxOutputTokens: this.maxOutputTokens,
      ...(input.params?.temperature !== undefined && { temperature: input.params.temperature }),
      ...(input.toolCallConcurrency && { toolCallConcurrency: input.toolCallConcurrency }),
      prepareStep: async ({ stepNumber, messages: sent }) => {
        const finalAnswer = await this.prepare(priorSteps.length + stepNumber, sent);
        return finalAnswer && hasTools ? { toolChoice: "none" as const } : undefined;
      },
      // O padrão do AI SDK repete sozinho: seriam chamadas, e custo, fora da regra.
      maxRetries: 0,
      abortSignal: AbortSignal.any([this.provider.signal, own.signal]),
      telemetry: { isEnabled: false },
      // O padrão é `console.error(error)`, e o erro carrega o pedido inteiro. `translate` registra.
      onError: () => {},
      stopWhen: async ({ steps }) => {
        const all = [...priorSteps, ...(steps as Step[])];
        for (const stop of stops) if (await stop({ steps: all })) return true;
        return this.mustStop();
      },
      onLanguageModelCallStart: (event) => {
        if (!live()) return;
        this.inFlight = {
          inputTokens: Math.max(
            tokensFromBytes(textBytes([input.instructions, event.messages, event.tools])) +
              (input.attachments?.tokens ?? 0),
            this.lastStepTokens,
          ),
          receivedBytes: 0,
        };
      },
      // Roda ao fim de cada chamada, antes de as ferramentas executarem e do próximo passo.
      onLanguageModelCallEnd: async (event) => {
        if (!live()) return;
        const tokens =
          readTokens(event.usage) ??
          estimatedTokens(this.inFlight?.inputTokens ?? 0, tokensFromBytes(byteLength(event.content)));
        const reported = provider.readCost?.(event.providerMetadata) ?? null;

        const cost: StepCost =
          reported === null ? this.estimate(tokens) : { micro: reported, source: "provider" };

        await this.account(
          tokens,
          cost,
          event.content.filter((part) => part.type === "tool-call").length,
        );
        if (!input.onCallEnd) return;
        try {
          await input.onCallEnd({
            text: event.content.map((part) => (part.type === "text" ? part.text : "")).join(""),
            tokens,
            costMicroUsd: cost.micro,
            totals: this.totals,
          });
        } catch (error) {
          // Exceção em gancho do AI SDK é engolida: quem para é o corte.
          logError("Falha ao registrar a chamada ao modelo", error);
          this.interrupt("error", "AI_ERROR");
        }
      },
      onStepEnd: async (step) => {
        if (!live() || !input.onStepEnd) return;
        try {
          await input.onStepEnd(step as Step);
        } catch (error) {
          // O AI SDK engoliria a exceção e seguiria sem o passo gravado.
          logError("Falha ao gravar o passo do turno de IA", error);
          this.interrupt("error", "AI_ERROR");
        }
      },
    });
    const reader = (result.stream as ReadableStream<StreamPart>).getReader();

    return {
      reader,
      steps: result.steps as PromiseLike<Step[]>,
      discard: () => {
        discarded = true;
        own.abort();
        reader.cancel().catch(() => {});
      },
    };
  }

  /**
   * Antes de cada chamada. Não pode seguir: corta o turno **e** lança, porque o corte sozinho deixaria a
   * chamada sair.
   */
  private async prepare(number: number, messages: ModelMessage[]): Promise<boolean> {
    const { input, current } = this;
    let finalAnswer = false;

    try {
      finalAnswer = (await input.beforeStep?.({ number }))?.finalAnswer ?? false;
    } catch (error) {
      logError("Falha ao conferir o passo do turno de IA", error);
      this.interrupt("error", "AI_ERROR");
    }
    if (input.limits && !this.closing) {
      const bytes = textBytes([input.instructions, messages, input.tools]);
      const tokens =
        tokensFromBytes(bytes, bytesPerToken(current.model)) + (input.attachments?.tokens ?? 0);

      if (tokens + this.maxOutputTokens > current.model.contextTokens) {
        this.interrupt("error", "AI_CONTEXT_TOO_LONG");
      }
    }
    if (this.closing) throw new Error("turno encerrado antes do passo");

    return finalAnswer;
  }

  private async read(
    call: Call,
  ): Promise<"ended" | { part: StreamPart } | { failure: { error: unknown } }> {
    try {
      const next = await Promise.race([call.reader.read(), this.interrupted]);
      if (next === "ended" || this.closing) return "ended";
      // Terminou sem `finish`: o provedor cortou a resposta.
      if (next.done) return { failure: { error: new Error("no output generated") } };

      const { value } = next;
      if (this.inFlight && "text" in value && typeof value.text === "string") {
        this.inFlight.receivedBytes += Buffer.byteLength(value.text);
      } else if (this.inFlight && value.type === "tool-input-delta") {
        this.inFlight.receivedBytes += Buffer.byteLength(value.delta);
      }
      return { part: value };
    } catch (error) {
      return this.closing ? "ended" : { failure: { error } };
    }
  }

  // --- Corpo: do primeiro pedaço ao fim ----------------------------------------------------------

  private streamOf(first: Call | null, buffered: StreamPart[]): ReadableStream<StreamPart> {
    let call = first;

    return new ReadableStream<StreamPart>(
      {
        pull: async (controller) => {
          for (;;) {
            if (!call || this.closing) break;

            const queued = buffered.shift();
            const next = queued ? { part: queued } : await this.read(call);
            if (next === "ended") break;

            const failure = "failure" in next ? next.failure : errorOf(next.part);
            if (failure) {
              const code = await this.translate(failure.error);
              call.discard();
              await this.end("error", code);
              break;
            }

            const { part } = next as { part: StreamPart };
            if (part.type === "abort") {
              await this.end("stopped", null);
              break;
            }
            this.watch(part);
            if (part.type !== "finish") {
              // A repetição abre outra mensagem no AI SDK; para quem lê, é a mesma.
              if (part.type === "start" && this.nudged) continue;
              controller.enqueue(part);
              return;
            }

            const verdict = await this.judge(part);
            if (verdict === "repeat") {
              const again = await this.nudge(call);
              if (again) {
                call = again;
                continue;
              }
              await this.end("error", this.stopCause ?? "AI_ERROR");
              break;
            }
            await (verdict ? this.end("error", verdict) : this.end("ok", null, part));
            break;
          }

          await this.closing;
          if (this.lastPart) controller.enqueue(this.lastPart);
          controller.close();
        },
        // Quem lia desistiu: conta como parada, e o provedor não segue gerando.
        cancel: () => this.interrupt("stopped", null),
      },
      { highWaterMark: 0 },
    );
  }

  private watch(part: StreamPart) {
    if (part.type === "start-step") this.stepSaidSomething = false;
    if (part.type === "tool-call" || (part.type === "text-delta" && part.text.trim())) {
      this.stepSaidSomething = true;
    }
  }

  /** O que fazer com o fim do laço: `null` é resposta boa. */
  private async judge(
    part: Extract<StreamPart, { type: "finish" }>,
  ): Promise<AiErrorCode | "repeat" | null> {
    if (this.stopCause) return this.stopCause;
    if (part.finishReason === "content-filter") return "AI_REFUSED";
    if (part.finishReason === "error") return "AI_ERROR";
    if (this.stepSaidSomething) return null;
    // O raciocínio gastou toda a saída: erro visível, e não mensagem em branco.
    if (part.finishReason === "length") return "AI_ERROR";

    return this.input.kind === "continue" && !this.nudged ? "repeat" : null;
  }

  /** Continuação vazia: mais uma chamada, no mesmo turno e na mesma linha de uso. */
  private async nudge(call: Call): Promise<Call | null> {
    this.nudged = true;
    if (await this.mustStop()) return null;

    try {
      // Só os passos completos: o último, vazio, tem no máximo raciocínio, que não é reenviado.
      const steps = (await call.steps).slice(0, -1);
      const messages = steps.flatMap((step) => step.response.messages);

      return this.call([...this.input.messages, ...messages, NUDGE], steps);
    } catch (error) {
      logError("Falha ao repetir a continuação da IA", error);
      return null;
    }
  }

  // --- Dinheiro ----------------------------------------------------------------------------------

  private estimate(tokens: TokenUsage): StepCost {
    const micro = estimateCost(this.current.model, tokens);

    // `resolveModel` já recusa modelo sem preço; se chegar aqui, conta o pior caso.
    return {
      micro: micro === null && this.platformPays ? this.ceiling : micro,
      source: "estimated",
    };
  }

  private async account(tokens: TokenUsage, cost: StepCost, toolCalls: number) {
    this.totals = addStep(this.totals, { tokens, cost, toolCalls });
    this.lastStepTokens = tokens.input + tokens.output;
    this.inFlight = null;

    try {
      await this.deps.saveUsageProgress(this.tenantId, this.usageId, this.progress);
      this.progressLost = false;
    } catch (error) {
      logError("Falha ao gravar o uso de IA", error);
      this.progressLost = true;
    }
  }

  /**
   * Antes de abrir mais um passo, com a chave da plataforma: teto do turno, teto do dia e fatia da
   * organização, relidos do banco. Não conseguiu medir ou conferir: para (falha fechada).
   */
  private async mustStop(): Promise<boolean> {
    if (this.closing) return true;
    if (!this.platformPays) return false;

    if (this.progressLost) {
      this.stopCause = "AI_ERROR";
    } else if ((this.totals.costMicroUsd ?? this.ceiling) >= this.ceiling) {
      this.stopCause = "AI_BUDGET_REACHED";
    } else {
      try {
        const reached = await this.deps.dailyBudgetReached(this.tenantId, { fresh: true });
        if (reached) this.stopCause = "AI_BUDGET_REACHED";
      } catch (error) {
        logError("Falha ao conferir o orçamento de IA", error);
        this.stopCause = "AI_ERROR";
      }
    }

    return this.stopCause !== null;
  }

  // --- Erros e fim -------------------------------------------------------------------------------

  /** Do erro do provedor ao código estável. O original morre aqui. */
  private async translate(error: unknown): Promise<AiErrorCode> {
    const { provider, key } = this.current;
    let code = provider.classifyError(error);

    // O sinal é só suspeita: a chave só é dada como recusada se o teste dela também a recusar.
    if (provider.suspectsKey(error)) {
      const check = await provider.validateKey(key.reveal()).catch(() => "unavailable" as const);

      if (check === "invalid") code = await refusedKey(key, this.deps.markKeyInvalid);
      else if (code === "AI_KEY_INVALID") code = "AI_ERROR";
    } else if (code === "AI_KEY_INVALID") {
      code = "AI_ERROR";
    }

    if (!QUIET_CODES.has(code) && !this.closing) {
      const { status } = readFailure(error);
      logError(
        "Falha no provedor de IA",
        new Error(`${provider.id}: ${code} (HTTP ${status ?? "desconhecido"}, chave ${key.origin})`),
      );
    }

    return code;
  }

  /** Parada pedida, tempo limite ou falha de quem chama: corta o provedor na hora. */
  private interrupt(outcome: TurnResult["outcome"], code: AiErrorCode | null) {
    if (this.closing) return;

    void this.end(outcome, code);
    this.markInterrupted();
    this.provider.abort();
  }

  /** Fecha o turno uma vez só. O primeiro desfecho vale. */
  private end(
    outcome: TurnResult["outcome"],
    errorCode: AiErrorCode | null,
    part?: StreamPart,
  ): Promise<void> {
    if (this.closing) return this.closing;

    clearTimeout(this.timer);
    this.input.abortSignal.removeEventListener("abort", this.onAbort);
    this.settleInFlight();
    this.lastPart =
      part ??
      (errorCode
        ? { type: "error", error: new AiError(errorCode, { beforeFirstChunk: false }) }
        : { type: "abort" });

    this.closing = this.deps
      .closeUsage(this.tenantId, this.usageId, {
        ...this.progress,
        outcome,
        errorCode,
        durationMs: Date.now() - this.startedAt,
        firstTokenMs: this.firstTokenMs,
      })
      .catch((error) => logError("Falha ao fechar o uso de IA", error))
      .then(() => {
        this.resolveDone({ outcome, errorCode, totals: this.totals, model: this.model });
      });

    return this.closing;
  }

  /** A chamada cortada foi cobrada, mas o provedor não diz quanto: estima pelo tamanho. */
  private settleInFlight() {
    if (!this.inFlight) return;

    const { inputTokens, receivedBytes } = this.inFlight;
    const tokens = estimatedTokens(inputTokens, tokensFromBytes(receivedBytes));
    this.inFlight = null;
    this.totals = addStep(this.totals, { tokens, cost: this.estimate(tokens), toolCalls: 0 });
  }
}

const errorOf = (part: StreamPart) => (part.type === "error" ? { error: part.error } : null);

/**
 * A entrada em bytes, sem os arquivos: a base64 de uma foto contaria como centenas de milhares de
 * tokens. O custo deles vem em `StreamModelInput.attachments`.
 */
const textBytes = (input: unknown) =>
  byteLength(
    JSON.stringify(input, (_key, value) =>
      value?.type === "file" && "data" in value ? { type: "file" } : value,
    ),
  );

const isUnavailable = (opening: Opening): opening is { failed: "AI_PROVIDER_UNAVAILABLE" } =>
  opening !== "ended" && "failed" in opening && opening.failed === "AI_PROVIDER_UNAVAILABLE";

/** Só para testes: troca o banco e o orçamento por versões de mentira. */
export const createStreamModel = (deps: RunDeps) => (input: StreamModelInput) =>
  new Turn(input, deps).start();

/**
 * Roda um turno. Resolve no primeiro pedaço do modelo, para a rota ainda poder responder o código HTTP
 * certo; antes disso, a falha é um `AiError` lançado (`releasesMessage` diz se a vaga volta). Depois,
 * chega como parte `error` do stream.
 */
export const streamModel = createStreamModel(realDeps);

/** O mesmo caminho e a mesma medição, sem stream: espera o fim e devolve o texto do último passo. */
export async function generateModel(
  input: StreamModelInput,
  run: (input: StreamModelInput) => Promise<ModelStream> = streamModel,
): Promise<TurnResult & { text: string; usageId: string }> {
  const { stream, done, usageId } = await run(input);
  let text = "";

  for await (const part of stream) {
    if (part.type === "start-step") text = "";
    if (part.type === "text-delta") text += part.text;
    if (part.type === "error") throw part.error;
  }

  return { ...(await done), text, usageId };
}

// --- Vetores ------------------------------------------------------------------------------------

/** Textos por chamada ao provedor, e chamadas ao mesmo tempo (o padrão do AI SDK é ilimitado). */
export const EMBEDDING_BATCH = 64;
const EMBEDDING_PARALLEL = 2;

export type EmbedModelInput = {
  purpose: "embedding";
  /** `provedor:id` de um `ai_model` com `kind = embedding`. */
  modelRef: string;
  values: string[];
  kind: EmbeddingKind;
  tenantId: string;
  /** `null`: trabalho sem pessoa na frente, como um job. */
  userId: string | null;
  runId?: string;
  abortSignal?: AbortSignal;
};

export type EmbedResult = {
  /** Um vetor por texto, na ordem. */
  vectors: number[][];
  tokens: number;
  /** Milionésimos de dólar. `null`: chave da organização em modelo sem preço. */
  costMicroUsd: bigint | null;
};

export type EmbedDeps = {
  resolveEmbedding(input: { tenantId: string; modelRef: string }): Promise<ResolvedEmbedding>;
  assertDailyBudget(tenantId: string | null): Promise<void>;
  dailyBudgetReached(tenantId: string | null, options: { fresh: boolean }): Promise<boolean>;
  openUsage: typeof openUsage;
  saveUsageProgress: typeof saveUsageProgress;
  closeUsage: typeof closeUsage;
  markKeyInvalid: typeof markKeyInvalid;
};

const realEmbedDeps: EmbedDeps = {
  resolveEmbedding,
  assertDailyBudget,
  dailyBudgetReached,
  openUsage,
  saveUsageProgress,
  closeUsage,
  markKeyInvalid,
};

/** Do erro do provedor ao código estável, como em um turno. O original morre aqui. */
async function embeddingFailure(
  { provider, key }: ResolvedEmbedding,
  error: unknown,
  mark: EmbedDeps["markKeyInvalid"],
) {
  let code = provider.classifyError(error);

  if (provider.suspectsKey(error)) {
    const check = await provider.validateKey(key.reveal()).catch(() => "unavailable" as const);

    if (check === "invalid") code = await refusedKey(key, mark);
    else if (code === "AI_KEY_INVALID") code = "AI_ERROR";
  } else if (code === "AI_KEY_INVALID") {
    code = "AI_ERROR";
  }

  const { status } = readFailure(error);
  logError(
    "Falha no provedor de vetores",
    new Error(`${provider.id}: ${code} (HTTP ${status ?? "desconhecido"}, chave ${key.origin})`),
  );

  return code;
}

/** O banco aceita o vetor zero, e a distância até ele vira `NaN`: aqui é a única barreira. */
const usableVector = (vector: number[], dimensions: number) =>
  vector.length === dimensions && vector.every(Number.isFinite) && vector.some((value) => value !== 0);

async function embed(input: EmbedModelInput, deps: EmbedDeps): Promise<EmbedResult> {
  if (input.values.length === 0) return { vectors: [], tokens: 0, costMicroUsd: 0n };

  const { tenantId } = input;
  const resolved = await deps.resolveEmbedding({ tenantId, modelRef: input.modelRef });
  const { model, provider, key } = resolved;
  const dimensions = model.dimensions as number;
  const platformPays = key.origin === "platform";
  if (platformPays) await deps.assertDailyBudget(tenantId);

  let usageId: string;
  try {
    usageId = await deps.openUsage({
      tenantId,
      actor: input.userId ? { userId: input.userId } : { userId: null },
      purpose: input.purpose,
      surface: input.kind === "document" ? "job" : "app",
      kind: "message",
      threadId: null,
      runId: input.runId ?? null,
      provider: model.provider,
      modelId: model.modelId,
      keyOrigin: key.origin,
    });
  } catch (error) {
    logError("Falha ao abrir o uso de IA", error);
    throw new AiError("AI_ERROR");
  }

  const startedAt = Date.now();
  let totals = emptyTotals();
  const progress = () => ({ provider: model.provider, modelId: model.modelId, totals });

  /** O provedor cobrou, informando ou não quanto: sem número dele, estima pelo tamanho. */
  const account = (values: string[], reported: number | undefined, metadata?: unknown) => {
    const measured = reported !== undefined && Number.isFinite(reported);
    const count = measured ? reported : tokensFromBytes(byteLength(values.join("")));
    const tokens = estimatedTokens(count, 0);
    const cost = provider.readCost?.(metadata) ?? null;
    const estimate = estimateCost(model, tokens) ?? (platformPays ? turnCeiling() : null);

    totals = addStep(totals, {
      tokens,
      cost:
        cost === null
          ? { micro: estimate, source: "estimated" }
          : { micro: cost, source: "provider" },
      toolCalls: 0,
    });
  };

  const batch = async (values: string[]) => {
    const timeout = AbortSignal.timeout(getEnv().AI_TURN_TIMEOUT_S * 1000);
    const signal = input.abortSignal ? AbortSignal.any([timeout, input.abortSignal]) : timeout;

    try {
      const result = await embedMany({
        model: provider.createEmbeddingModel({ apiKey: key.reveal(), modelId: model.modelId, dimensions }),
        values,
        dimensions,
        providerOptions: provider.embeddingOptions?.({ kind: input.kind }),
        maxParallelCalls: 1,
        maxRetries: 0,
        abortSignal: signal,
        telemetry: { isEnabled: false },
      });
      account(values, result.usage.tokens, result.providerMetadata);

      if (!result.embeddings.every((vector) => usableVector(vector, dimensions))) {
        throw new AiError("AI_ERROR");
      }
      return result.embeddings;
    } catch (error) {
      if (error instanceof AiError) throw error;
      // Cortada no meio: o provedor pode ter cobrado sem dizer quanto.
      if (signal.aborted) {
        account(values, undefined);
        throw new AiError(timeout.aborted ? "AI_TIMEOUT" : "AI_INTERRUPTED");
      }
      throw new AiError(await embeddingFailure(resolved, error, deps.markKeyInvalid));
    }
  };

  const finish = (outcome: "ok" | "error", errorCode: AiErrorCode | null) =>
    deps
      .closeUsage(tenantId, usageId, {
        ...progress(),
        outcome,
        errorCode,
        durationMs: Date.now() - startedAt,
        firstTokenMs: null,
      })
      .catch((error) => logError("Falha ao fechar o uso de IA", error));

  const batches: string[][] = [];
  for (let start = 0; start < input.values.length; start += EMBEDDING_BATCH) {
    batches.push(input.values.slice(start, start + EMBEDDING_BATCH));
  }

  const vectors: number[][] = [];
  try {
    for (let next = 0; next < batches.length; next += EMBEDDING_PARALLEL) {
      if (next > 0 && platformPays && (await deps.dailyBudgetReached(tenantId, { fresh: true }))) {
        throw new AiError("AI_BUDGET_REACHED");
      }

      // `allSettled`: o lote que deu certo entra no custo mesmo que o vizinho falhe.
      const window = await Promise.allSettled(
        batches.slice(next, next + EMBEDDING_PARALLEL).map(batch),
      );
      await deps.saveUsageProgress(tenantId, usageId, progress());

      for (const result of window) {
        if (result.status === "rejected") throw result.reason;
        vectors.push(...result.value);
      }
    }
  } catch (error) {
    if (!(error instanceof AiError)) logError("Falha ao gerar vetores", error);
    const failure = error instanceof AiError ? error : new AiError("AI_ERROR");
    await finish("error", failure.aiCode);
    throw failure;
  }

  await finish("ok", null);

  return { vectors, tokens: totals.tokens.input, costMicroUsd: totals.costMicroUsd };
}

/** Só para testes: troca o banco e o orçamento por versões de mentira. */
export const createEmbedModel = (deps: EmbedDeps) => (input: EmbedModelInput) => embed(input, deps);

/**
 * Vetores de uma lista de textos, o **único** caminho até um modelo de vetores: lotes, dois ao mesmo
 * tempo, uma linha de `ai_usage` por chamada e o teto do dia relido entre lotes. Falha é `AiError`;
 * não há nova tentativa aqui (quem prepara documento é o job). **Nunca chame dentro de uma
 * transação.**
 */
export const embedModel = createEmbedModel(realEmbedDeps);
