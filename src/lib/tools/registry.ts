import { logError } from "@/api/log";
import { createLimiter } from "@/api/rate-limit";
import { audit, countAuditRows } from "@/lib/audit";
import type { ToolPrincipal } from "@/lib/auth/principal";
import { type ApprovalStore, requestApproval } from "@/lib/tools/approval";
import { approvalStore } from "@/lib/tools/approval-store";
import {
  type Click,
  type ConfirmationEnd,
  type ConfirmationStore,
  createConfirmationGate,
} from "@/lib/tools/confirmation";
import { confirmationStore } from "@/lib/tools/confirmation-store";
import { recordToolCall, type ToolCallRecord } from "@/lib/tools/call-store";
import { createDispatcher, type Fetch } from "@/lib/tools/dispatcher";
import { failureOf, toolError } from "@/lib/tools/errors";
import { cleanOutcome, fullText, ok, refused, visibleText } from "@/lib/tools/outcome";
import { LOCK_OF, type ToolScope } from "@/lib/tools/sets";
import type { DefinedTool, Outcome, Summary, ToolAccess, ToolContext } from "@/lib/tools/types";

/** Seleção e execução das ferramentas: os dois pontos que todo adaptador usa (MCP, chat, agentes). */

const allows = (tool: DefinedTool, access: ToolAccess, scope: ToolScope) => {
  const lock = LOCK_OF[tool.category];
  return (
    tool.scope === scope &&
    access.sets.includes(tool.set) &&
    (lock === null || access.locks[lock]) &&
    tool.permissions.every((permission) => access.permissions.includes(permission)) &&
    (access.only === undefined || access.only.includes(tool.name)) &&
    (access.audience !== "external" || tool.external)
  );
};

/**
 * As ferramentas que existem para este acesso, na ordem do catálogo. O que não passa não é registrado:
 * some da lista, e chamar pelo nome responde "ferramenta desconhecida".
 */
export const selectTools = (
  catalog: readonly DefinedTool[],
  access: ToolAccess,
  scope: ToolScope = "tenant",
) => catalog.filter((tool) => allows(tool, access, scope));

type Budget = () => Promise<{ allowed: boolean; retryAfter: number }>;

export type ToolEnv = {
  principal: ToolPrincipal;
  access: ToolAccess;
  /** O orçamento da origem, que é do adaptador (no MCP, `MCP_RATE_PER_MIN` por conexão). */
  budget?: Budget;
  /** O das chamadas que não são consulta, além do de cima. Pedir um resumo conta (no MCP, `MCP_RATE_WRITE_PER_MIN`). */
  writeBudget?: Budget;
};

/** Trocados só em teste (`testing.ts`). */
export type ToolDeps = {
  fetch?: Fetch;
  origin?: string;
  timeoutMs?: number;
  record: (call: ToolCallRecord) => Promise<void>;
  audit: typeof audit;
  confirmations: ConfirmationStore;
  approvals: ApprovalStore;
};

const defaultDeps: ToolDeps = {
  record: recordToolCall,
  audit,
  confirmations: confirmationStore,
  approvals: approvalStore,
};

const MAX_ELEMENTS = 5000;
const MAX_ARGUMENT_DEPTH = 10;

/** `null` vira ausente, e todo texto perde o que não se vê. Lança se passar do tamanho. */
function normalize(value: unknown, count: { elements: number }, depth = 0): unknown {
  count.elements += 1;
  if (count.elements > MAX_ELEMENTS || depth > MAX_ARGUMENT_DEPTH) throw new Error("grande demais");
  if (typeof value === "string") return visibleText(value.normalize("NFC"));
  if (Array.isArray(value)) return value.map((item) => normalize(item, count, depth + 1));
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value).flatMap(([key, item]) =>
      item === null || item === undefined ? [] : [[key, normalize(item, count, depth + 1)]],
    ),
  );
}

type Parsed = { args: Record<string, unknown> } | { failure: Outcome };

function parseArguments(tool: DefinedTool, raw: unknown): Parsed {
  let input: unknown;
  try {
    input = normalize(raw ?? {}, { elements: 0 });
  } catch {
    return { failure: toolError("entrada_invalida", { motivo: "Argumentos grandes demais." }) };
  }
  const parsed = tool.inputSchema.safeParse(input);
  if (parsed.success) return { args: parsed.data as Record<string, unknown> };

  // Só o caminho e o tipo do problema: o valor enviado não volta.
  const campos = parsed.error.issues.slice(0, 5).map((issue) => ({
    campo: issue.path.join(".") || (issue.code === "unrecognized_keys" ? issue.keys.join(", ") : ""),
    problema: issue.message,
  }));
  return { failure: toolError("entrada_invalida", { campos }) };
}

const hourly = new Map<string, ReturnType<typeof createLimiter>>();

/** O teto próprio da ferramenta, por origem. */
function hourlyBudget({ name, hourlyLimit }: DefinedTool, budgetKey: string) {
  if (hourlyLimit === null) return null;
  let limiter = hourly.get(name);
  if (!limiter) {
    limiter = createLimiter({ name: `tool-hour:${name}`, limit: hourlyLimit, windowMs: 3_600_000 });
    hourly.set(name, limiter);
  }
  return limiter(budgetKey);
}

async function overBudget(
  tool: DefinedTool,
  { principal, budget, writeBudget }: ToolEnv,
): Promise<Outcome | null> {
  const writes = tool.category === "read" ? undefined : writeBudget;
  for (const spend of [budget, writes, () => hourlyBudget(tool, principal.budgetKey)]) {
    const result = await spend?.();
    if (result && !result.allowed) {
      return toolError("limite_de_chamadas", { tente_em_segundos: result.retryAfter });
    }
  }
  return null;
}

/**
 * Escrita que só sai depois do "sim" da pessoa. No chat e nos agentes isso vale para toda escrita, com
 * ou sem confirmação declarada; a exceção é a que alguém armou para rodar sozinha.
 */
function needsGate(tool: DefinedTool, { principal, access }: ToolEnv) {
  if (tool.category === "read") return false;
  if (tool.confirmation !== "none") return true;
  if (principal.via === "mcp") return false;
  return !(
    principal.via === "agent" &&
    tool.category === "write" &&
    access.autonomous?.includes(tool.name)
  );
}

/** O cartão de quem não traz `preview`: o nome da ação e o que foi pedido, campo a campo. */
const plainSummary = ({ title }: DefinedTool, args: Record<string, unknown>): Summary => ({
  title,
  lines: Object.entries(args).flatMap(([name, value]) =>
    fullText(name, typeof value === "object" ? JSON.stringify(value) : String(value)),
  ),
});

/** O resumo da escrita que não declara confirmação. Lê pelas rotas do `preview`, nunca pelas da escrita. */
async function previewOf(
  tool: DefinedTool,
  args: Record<string, unknown>,
  { principal, access }: ToolEnv,
  { fetch, origin, timeoutMs }: ToolDeps,
): Promise<Summary | Outcome> {
  const { preview } = tool;
  if (!preview) return plainSummary(tool, args);
  const call = createDispatcher({
    tool: { ...tool, routes: preview.routes },
    principal,
    beforeWrite: () => {
      throw new Error(`Ferramenta ${tool.name}: preview não escreve`);
    },
    onWritten: () => {},
    fetch,
    origin,
    timeoutMs,
  });
  return preview.describe({ call, access }, args);
}

async function execute(
  tool: DefinedTool,
  args: Record<string, unknown>,
  env: ToolEnv,
  deps: ToolDeps,
  click?: Click,
): Promise<Outcome> {
  const { principal, access } = env;
  let gateClosed = needsGate(tool, env);
  let violation: Error | undefined;
  let written = 0;
  /** A ferramenta que engole o erro ainda termina em `erro_interno`. */
  const violate = (message: string): never => {
    violation ??= new Error(`Ferramenta ${tool.name}: ${message}`);
    throw violation;
  };
  const confirmation = createConfirmationGate(tool, args, principal, deps.confirmations, click);

  // No chat, a escrita que o MCP faz direto também espera o clique. O estado é o próprio resumo, montado de
  // novo no clique: etiqueta ou cliente que mudou de nome não é o que a pessoa leu.
  if (principal.via === "assistant" && tool.category === "write" && tool.confirmation === "none") {
    const summary = await previewOf(tool, args, env, deps);
    if ("kind" in summary) return summary;
    const pending = await confirmation.ask(summary, summary);
    if (pending) return pending;
    gateClosed = false;
  }

  const ctx: ToolContext = {
    principal,
    access,
    call: createDispatcher({
      tool,
      principal,
      beforeWrite: () => {
        if (gateClosed) violate("rota de escrita antes da confirmação");
      },
      onWritten: () => {
        written += 1;
        if (click) click.wrote = true;
      },
      fetch: deps.fetch,
      origin: deps.origin,
      timeoutMs: deps.timeoutMs,
    }),
    requireConfirmation: async (given, summary, { state } = {}) => {
      if (tool.confirmation !== "token") violate("requireConfirmation sem confirmation token");
      // O código é do MCP e, no chat, quem confirma é o clique da pessoa. Nos agentes o clique ainda não
      // existe (fase AG3): até lá a falha é fechada e a escrita não sai.
      if (principal.via === "agent") violate("no agente a confirmação por clique ainda não existe");
      // O que se confirma é o pedido inteiro, nunca um recorte que a ferramenta escolheu.
      if (given !== args) violate("confirme com os argumentos da chamada");
      const pending = await confirmation.ask(summary, state);
      if (pending === null) gateClosed = false;
      return pending;
    },
    requestApproval: async (id) => {
      if (tool.confirmation !== "human") violate("requestApproval sem confirmation human");
      // No chat e nos agentes o cartão que decide ainda não existe (fase AC5 do chat): falha fechada.
      if (principal.via !== "mcp") violate("a aprovação fora do MCP ainda não existe");
      return requestApproval(tool, id, principal, ctx.call, deps.approvals);
    },
    skipConfirmation: () => {
      if (!tool.conditionalConfirmation) violate("skipConfirmation sem conditionalConfirmation");
      if (principal.via === "mcp") gateClosed = false;
    },
  };

  const { result, rows } = await countAuditRows(() => tool.execute(ctx, args));

  // Escrita sem trilha não existe, nem quando a ferramenta falha depois de escrever: se nenhuma rota
  // gravou, grava aqui, só com ids e contagens.
  if (written > 0 && rows === 0) {
    await deps.audit("tool.write_executed", {
      actor: principal.portal
        ? { type: "portal_user", id: principal.portal.portalUserId }
        : { id: principal.userId },
      tenantId: principal.tenantId,
      origin: { via: principal.via, viaId: principal.viaId },
      metadata: { tool: tool.name, via: principal.via, viaId: principal.viaId, routes: written },
    });
  }
  await confirmation.settle(
    result.status === "fulfilled" && !violation ? result.value : undefined,
    written > 0,
  );
  if (violation) throw violation;
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

async function decide(
  tool: DefinedTool,
  args: Record<string, unknown>,
  env: ToolEnv,
  deps: ToolDeps,
  click?: Click,
): Promise<Outcome> {
  const exhausted = await overBudget(tool, env);
  if (exhausted) return exhausted;
  // A lista já veio filtrada; conferir de novo fecha o caso do adaptador que chama pelo nome.
  if (!allows(tool, env.access, env.principal.scope)) return toolError("sem_permissao");
  if (env.principal.dryRun && tool.category !== "read") {
    return refused("simulado", {
      mensagem: "Simulação: nada foi alterado.",
      ferramenta: tool.name,
      argumentos: args,
    });
  }
  return execute(tool, args, env, deps, click);
}

/**
 * O ponto único de execução. **Nunca lança**: toda falha vira um desfecho, já limpo para o modelo. O
 * adaptador só o escreve (`textForModel`).
 */
export const runTool = (
  tool: DefinedTool,
  rawArgs: unknown,
  env: ToolEnv,
  deps: ToolDeps = defaultDeps,
): Promise<Outcome> => run(tool, rawArgs, env, deps);

async function run(
  tool: DefinedTool,
  rawArgs: unknown,
  env: ToolEnv,
  deps: ToolDeps,
  click?: Click,
): Promise<Outcome> {
  const parsed = parseArguments(tool, rawArgs);
  // Recusa do contrato: não gasta orçamento nem vira linha em `tool_call`.
  if ("failure" in parsed) return cleanOutcome(parsed.failure);

  const startedAt = performance.now();
  let outcome: Outcome;
  try {
    outcome = cleanOutcome(await decide(tool, parsed.args, env, deps, click));
  } catch (error) {
    logError(`Falha na ferramenta ${tool.name}`, error);
    outcome = cleanOutcome(toolError("erro_interno"));
  }

  const code = outcome.kind === "ok" ? null : outcome.code;
  try {
    await deps.record({
      principal: env.principal,
      tool: tool.name,
      category: tool.category,
      outcome: code === "simulado" ? "simulated" : outcome.kind,
      code,
      durationMs: Math.round(performance.now() - startedAt),
    });
  } catch (error) {
    logError("Falha ao registrar a chamada de ferramenta", error);
  }
  return outcome;
}

export type ClickResult = ConfirmationEnd & {
  /** O que o modelo lê no lugar do pedido pendente. */
  outcome: Outcome;
  /** `false`: o pedido já não estava de pé, e a ferramenta nem rodou. */
  ran: boolean;
};

const endedWith = ({ status, outcomeCode }: ConfirmationEnd): Outcome => {
  if (status === "executed") return ok({ feito: true });
  if (status === "failed") return failureOf(outcomeCode);
  if (status === "refused") return toolError("cancelado_pela_pessoa");
  return toolError(status === "expired" ? "pedido_vencido" : "desfecho_desconhecido");
};

/** O desfecho de um pedido que não rodou agora, pelo que o registro diz. */
export const outcomeOfEnd = (end: ConfirmationEnd) => cleanOutcome(endedWith(end));

/**
 * O clique da pessoa no cartão: o único jeito de uma escrita sair no chat. Quem chama é a rota de clique,
 * com a sessão de quem é dono da conversa; `env` é o acesso **de agora**, e `args` são os da chamada
 * gravada, nunca os do pedido. O registro é consumido uma vez, antes de tudo: dois cliques, uma escrita.
 */
export async function confirmByClick(
  {
    confirmationId,
    tool,
    args,
    env,
  }: { confirmationId: string; tool: DefinedTool; args: unknown; env: ToolEnv },
  deps: ToolDeps = defaultDeps,
): Promise<ClickResult> {
  const { via, viaId, userId, tenantId, scope } = env.principal;
  if (via !== "assistant" || scope !== "tenant" || !userId || !tenantId || tool.category !== "write") {
    throw new Error("Confirmação por clique fora do assistente da equipe");
  }

  const match = { id: confirmationId, tenantId, via, viaId, userId, tool: tool.name };
  const claimed = await deps.confirmations.claim(match);
  if (!claimed) {
    const end = await deps.confirmations.close(match);
    return { ...end, outcome: outcomeOfEnd(end), ran: false };
  }

  const click: Click = { id: confirmationId, ...claimed, opened: false, wrote: false };
  let outcome = await run(tool, args, env, deps, click);
  // Terminou bem sem passar pelo portão: não era o que a pessoa confirmou.
  if (outcome.kind === "ok" && !click.opened) outcome = cleanOutcome(toolError("confirmacao_invalida"));
  if (outcome.kind !== "ok" && click.wrote) {
    // Escreveu, ou passou do prazo, e não terminou bem: ninguém sabe. O registro fica em `executing`.
    return { ...endUnknown, outcome: outcomeOfEnd(endUnknown), ran: true };
  }

  const end: ConfirmationEnd =
    outcome.kind === "ok"
      ? { status: "executed", outcomeCode: null }
      : { status: "failed", outcomeCode: outcome.code };
  try {
    await deps.confirmations.settle({
      id: confirmationId,
      tenantId,
      status: end.status as "executed" | "failed",
      outcomeCode: end.outcomeCode,
    });
  } catch (error) {
    // A escrita já aconteceu (ou não): o registro não muda a resposta.
    logError("Falha ao fechar a confirmação por clique", error);
  }
  return { ...end, outcome, ran: true };
}

const endUnknown: ConfirmationEnd = { status: "unknown", outcomeCode: null };
