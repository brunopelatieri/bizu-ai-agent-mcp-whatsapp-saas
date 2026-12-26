import { randomUUID } from "node:crypto";
import { logError } from "@/api/log";
import type { AiThreadRow } from "@/db/schema/ai";
import { loadAttachments, resolveAttachments } from "@/lib/ai-chat/attachments";
import { stillAllowed } from "@/lib/ai-chat/authority";
import { turnComposer, type TurnPlan } from "@/lib/ai-chat/composer";
import { agentLocked, agentUnavailable, THREAD_NOT_FOUND } from "@/lib/ai-chat/errors";
import { buildHistory } from "@/lib/ai-chat/history";
import { buildInstructions } from "@/lib/ai-chat/instructions";
import { TURN_POLL_MS } from "@/lib/ai-chat/limits";
import { withScreen } from "@/lib/ai-chat/screen-context";
import { type AiSettingRow, modelPreferences } from "@/lib/ai-chat/settings-store";
import {
  abandonTurn,
  addQuestion,
  findThread,
  finishAnswer,
  recentMessages,
  reopenAnswer,
  saveAnswerProgress,
  isPortal,
  type TeamOwner,
  type ThreadOwner,
  type TurnRef,
} from "@/lib/ai-chat/thread-store";
import { INBOX_TOOLS, turnTools } from "@/lib/ai-chat/tools";
import { acquireTurn, registerTurn, turnMustStop, unregisterTurn } from "@/lib/ai-chat/turn-lock";
import { assertDailyBudget } from "@/lib/ai/budget";
import { listCatalog } from "@/lib/ai/catalog";
import { AiError, type AiErrorCode, releasesMessage } from "@/lib/ai/errors";
import { modelRef, resolveModel } from "@/lib/ai/resolve";
import { streamModel, type ModelStream } from "@/lib/ai/run";
import { toModelMessages, uiStreamResponse } from "@/lib/ai/ui-stream";
import {
  abandonUsage,
  claimMessage,
  claimPortalMessage,
  type MessageClaim,
  releaseMessage,
} from "@/lib/ai/usage-store";
import { roleLabel } from "@/lib/auth/permissions";
import type { AiFilePart, AiMessageMetadata, ChatRequest } from "@/lib/schemas/ai-chat";
import { notFound, TenantRuleError } from "@/lib/tenant/errors";

/**
 * O motor do turno: do pedido já autorizado ao stream e à gravação. A rota confere antes a sessão, o
 * plano, a permissão, o aviso e as mensagens por minuto. É um só para a equipe (`runTurn`), para o
 * `/admin` (`platform/turn.ts`) e para o portal (`portal/turn.ts`): cada um traz o próprio plano, e o
 * resto é igual.
 *
 * O turno não depende do navegador: quem fecha a aba no meio encontra a resposta inteira ao voltar
 * (C16). Parar é outro pedido (`requestStop`).
 */

export type TurnInput = {
  owner: TeamOwner;
  sessionId: string;
  tenant: { name: string; role: string };
  setting: AiSettingRow;
  request: ChatRequest;
};

/** O plano com a conferência de quem o autorizou: sem ela, o turno não roda. */
type RunnablePlan = TurnPlan &
  Required<Pick<TurnPlan, "stillAllowed">> & {
    /** Só no portal, onde é obrigatório: o que o owner deixa o cliente gastar, com qualquer chave. */
    portal?: { dailyPerCustomer: number; monthlyCap: number | null };
  };

export type EngineInput = {
  owner: ThreadOwner;
  request: ChatRequest;
  /** Só leitura: roda antes de o turno ser tomado. */
  plan: (thread: AiThreadRow | null) => Promise<RunnablePlan>;
  /** O que o navegador vê de um erro depois que o stream começou. Padrão: o próprio erro. */
  shownError?: (error: unknown) => unknown;
};

const STREAM_HEADERS = {
  "Cache-Control": "no-store",
  // Proxy que junta a resposta entregaria tudo no fim.
  "X-Accel-Buffering": "no",
};

/** O que o navegador recebe: a mensagem da tabela de erros e o código. Nada do provedor. */
const errorText = (error: unknown) => {
  const { message, code } = error instanceof TenantRuleError ? error : new AiError("AI_ERROR");
  return JSON.stringify({ error: message, code });
};

/** O que vai rodar. Só leitura: nada foi gravado, contado nem enviado. */
async function planTurn(input: TurnInput, thread: AiThreadRow | null): Promise<TurnPlan> {
  const { owner, sessionId, tenant, setting, request } = input;
  if (thread && request.agentId) throw agentLocked();

  const agentId = thread ? thread.agentId : request.agentId;
  if (agentId) {
    const compose = turnComposer();
    if (!compose) throw agentUnavailable();
    return compose({ ...owner, agentId, thread });
  }

  const chosen =
    thread?.modelId && (await listCatalog()).find((model) => model.id === thread.modelId);
  const resolved = await resolveModel(
    { tenantId: owner.tenantId, surface: "app", threadModel: chosen ? modelRef(chosen) : null },
    { preferences: modelPreferences },
  );

  // Modelo que não chama ferramentas só conversa, e as instruções dizem isso a ele.
  const reach = resolved.model.capabilities.includes("tools")
    ? await turnTools({ ...owner, sessionId }, request.threadId)
    : { areaLabels: [], writes: false };
  if (!reach) throw new AiError("AI_DISABLED");
  const { areaLabels, writes, ...tools } = reach;

  return {
    resolved,
    ...tools,
    instructions: buildInstructions({
      tenantName: tenant.name,
      roleLabel: roleLabel(tenant.role),
      tenantInstructions: setting.instructions,
      areas: areaLabels,
      writes,
    }),
  };
}

/** O turno da equipe. */
export const runTurn = (input: TurnInput): Promise<Response> => {
  const { owner, sessionId, request } = input;

  return startTurn({
    owner,
    request,
    plan: async (thread) => {
      const plan = await planTurn(input, thread);
      return {
        ...plan,
        stillAllowed: plan.stillAllowed ?? (() => stillAllowed({ ...owner, sessionId })),
      };
    },
  });
};

export async function startTurn(input: EngineInput): Promise<Response> {
  const { owner, request } = input;
  const thread = await findThread(owner, request.threadId);
  if (!thread && request.kind === "continue") throw notFound(THREAD_NOT_FOUND);

  const plan = await input.plan(thread);
  const platformPays = plan.resolved.key.origin === "platform";
  if (platformPays) await assertDailyBudget(owner.tenantId);

  // Antes de tomar o turno: arquivo recusado não grava nada nem gasta a vaga.
  const files = await resolveAttachments(
    owner,
    request.threadId,
    request.message?.attachments?.map(({ fileId }) => fileId) ?? [],
    plan.resolved.model.capabilities,
  );

  const turnId = randomUUID();
  const turn: TurnRef = { ...owner, threadId: request.threadId, turnId };
  const { usageId } = await acquireTurn(owner, {
    threadId: request.threadId,
    kind: request.kind,
    turnId,
    text: request.message?.text ?? "",
    agentId: request.agentId,
    daily: dailyLimitOf(input, plan),
  });

  const spent: Spent = { claims: [], usageId };
  let answer: { id: string; parts: unknown[] };

  try {
    // A última trava: nenhuma recusa anterior gasta a vaga. A continuação não gasta cota, e quem decide
    // que é uma é `acquireTurn`, não o corpo do pedido.
    if (request.kind === "message") await claimAll(owner, plan, platformPays, spent);
    answer = await openAnswer(turn, request, modelRef(plan.resolved.model), files);
  } catch (error) {
    await quietly("Falha ao soltar a conversa", abandonTurn(turn));
    await giveBack(spent, plan, codeOf(error));
    throw error;
  }

  return new RunningTurn(input, plan, turn, answer, spent).start();
}

/** O que o turno já tomou, e devolve se o modelo não chegar a responder. */
type Spent = { claims: MessageClaim[]; usageId?: string };

/** No portal, o limite do dia e a linha de uso que `acquireTurn` abre com ele. */
function dailyLimitOf({ owner, request }: EngineInput, plan: RunnablePlan) {
  if (!isPortal(owner)) return undefined;
  // Sem os limites do owner, não roda: o portal nunca é ilimitado por engano.
  if (!plan.portal) throw new Error("O turno do portal exige os limites do owner");
  const { model, key, surface, tenantId } = plan.resolved;

  return {
    limit: plan.portal.dailyPerCustomer,
    usage: {
      tenantId,
      actor: { portalUserId: owner.portalUserId, customerId: owner.customerId },
      purpose: "chat" as const,
      surface,
      kind: request.kind,
      threadId: request.threadId,
      runId: null,
      provider: model.provider,
      modelId: model.modelId,
      keyOrigin: key.origin,
    },
  };
}

/**
 * As vagas do mês. A da organização, só quando a plataforma paga; a do portal, com qualquer chave, porque
 * o teto é do owner. A do `/admin` não gasta a de ninguém: ali só valem os tetos em dinheiro.
 */
async function claimAll(
  owner: ThreadOwner,
  { portal }: RunnablePlan,
  platformPays: boolean,
  { claims }: Spent,
) {
  if (owner.tenantId === null) return;
  if (portal) claims.push(await claimPortalMessage(owner.tenantId, portal.monthlyCap));
  if (platformPays) claims.push(await claimMessage(owner.tenantId));
}

const codeOf = (error: unknown) => (error instanceof AiError ? error.aiCode : "AI_ERROR");

async function openAnswer(
  turn: TurnRef,
  { message }: ChatRequest,
  model: string,
  files: AiFilePart[],
) {
  if (message) return { id: await addQuestion(turn, message.text, model, files), parts: [] };

  const reopened = await reopenAnswer(turn, model);
  if (!reopened) throw notFound(THREAD_NOT_FOUND);
  return reopened;
}

const quietly = (what: string, work: Promise<unknown>) =>
  work.catch((error: unknown) => logError(what, error));

/** A linha já fechada por `streamModel` não muda: `abandonUsage` só alcança a que ficou aberta. */
async function giveBack({ claims, usageId }: Spent, { resolved }: RunnablePlan, code: AiErrorCode) {
  const { provider, modelId } = resolved.model;
  for (const claim of claims) {
    await quietly("Falha ao devolver a vaga da mensagem", releaseMessage(claim));
  }
  if (usageId) {
    await quietly(
      "Falha ao fechar o uso do turno",
      abandonUsage(resolved.tenantId, usageId, { provider, modelId, errorCode: code }),
    );
  }
}

/** Da pergunta gravada à resposta gravada. Em todo desfecho a conversa é solta uma vez. */
class RunningTurn {
  private readonly controller: AbortController;
  private readonly poll: NodeJS.Timeout;
  private checking: Promise<void> | null = null;
  /** O que já dá para gravar se o fim não chegar pelo caminho normal. */
  private parts: unknown[];
  private model: string;
  private settled = false;

  constructor(
    private readonly input: EngineInput,
    private readonly plan: RunnablePlan,
    private readonly turn: TurnRef,
    private readonly answer: { id: string; parts: unknown[] },
    private readonly spent: Spent,
  ) {
    this.parts = answer.parts;
    this.model = modelRef(plan.resolved.model);
    this.controller = registerTurn(turn.turnId);
    this.poll = setInterval(() => void this.checkpoint(), TURN_POLL_MS);
    this.poll.unref();
  }

  async start(): Promise<Response> {
    const { plan, turn, input, answer } = this;

    try {
      if (!(await plan.stillAllowed())) throw new AiError("AI_DISABLED");

      const { contextTokens, capabilities } = plan.resolved.model;
      const rows = await recentMessages(input.owner, turn.threadId);
      const history = await loadAttachments(
        input.owner,
        turn.threadId,
        buildHistory(rows, {
          contextTokens,
          capabilities,
          tools: Object.keys(plan.tools ?? {}),
          mayChange: INBOX_TOOLS,
        }),
      );
      const running = await streamModel({
        purpose: "chat",
        kind: input.request.kind,
        actor: isPortal(input.owner)
          ? { portalUserId: input.owner.portalUserId, customerId: input.owner.customerId }
          : { userId: input.owner.userId },
        threadId: turn.threadId,
        usageId: this.spent.usageId,
        resolved: plan.resolved,
        instructions: plan.instructions,
        messages: await toModelMessages(
          withScreen(history.messages, input.request.screen, plan.areas),
        ),
        attachments: history.attachments,
        tools: plan.tools,
        stopWhen: plan.stopWhen,
        abortSignal: this.controller.signal,
        onStepEnd: () => this.checkpoint(),
      });
      this.model = `${running.model.provider}:${running.model.modelId}`;

      return this.respond(running, answer);
    } catch (error) {
      // Antes do primeiro pedaço: a rota ainda responde o código HTTP certo.
      if (!(error instanceof AiError)) logError("Falha ao começar o turno do assistente", error);
      const failure = error instanceof AiError ? error : new AiError("AI_ERROR");
      await this.settle("error", failure.aiCode);
      if (releasesMessage(failure)) await giveBack(this.spent, plan, failure.aiCode);
      throw failure;
    }
  }

  private respond(running: ModelStream, answer: { id: string; parts: unknown[] }) {
    const metadata: AiMessageMetadata = {
      modelLabel: running.model.label,
      fallback: running.model.fallback,
    };

    return uiStreamResponse({
      stream: running.stream,
      messageId: answer.id,
      continued: this.input.request.kind === "continue" ? answer.parts : undefined,
      metadata,
      errorText: (error) => errorText(this.input.shownError?.(error) ?? error),
      headers: STREAM_HEADERS,
      onStep: async (parts) => {
        this.parts = parts;
        await quietly(
          "Falha ao gravar o passo do assistente",
          saveAnswerProgress(this.turn, answer.id, parts),
        );
      },
      onEnd: async (parts) => {
        this.parts = parts;
        await this.settleWith(running);
      },
      // Rede de segurança: se o stream quebrou antes de `onEnd`, a conversa não fica presa.
      onConsumed: () => void this.settleWith(running),
    });
  }

  private async settleWith(running: ModelStream) {
    const { outcome, errorCode } = await running.done;

    if (outcome === "ok") await this.settle("complete", null);
    else if (outcome === "stopped") await this.settle("stopped", null);
    else await this.settle("error", errorCode ?? "AI_ERROR");
  }

  /** Grava a resposta e solta a conversa. Só a primeira chamada vale. */
  private async settle(status: "complete" | "stopped" | "error", errorCode: string | null) {
    if (this.settled) return;
    this.settled = true;
    clearInterval(this.poll);
    unregisterTurn(this.turn.turnId);

    // Se a gravação falhar, a próxima leitura solta o turno vencido e marca a resposta.
    await quietly(
      "Falha ao gravar a resposta do assistente",
      finishAnswer(this.turn, this.answer.id, {
        parts: this.parts,
        status,
        errorCode,
        model: this.model,
      }),
    );
  }

  /** Entre os passos e a cada 2 s. Quem chega com uma conferência em curso espera a mesma. */
  private checkpoint(): Promise<void> {
    this.checking ??= this.recheck().finally(() => {
      this.checking = null;
    });
    return this.checking;
  }

  /** Pediram para parar? O que autorizou o turno ainda vale? Não deu para saber: para. */
  private async recheck() {
    if (this.settled) return;

    const stop = await turnMustStop(this.turn).catch((error: unknown) => {
      logError("Falha ao conferir a parada do turno", error);
      return true;
    });
    if (stop || !(await this.plan.stillAllowed())) this.controller.abort();
  }
}
