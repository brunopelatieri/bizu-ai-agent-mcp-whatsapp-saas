import { storableParts } from "@/lib/ai/ui-stream";
import type { AiDecision, AiDecisionStatus } from "@/lib/schemas/ai-chat";
import { readOutcomeText, textForModel } from "@/lib/tools/outcome";
import type { Outcome } from "@/lib/tools/types";

/**
 * O pedido de confirmação dentro da mensagem gravada. Pendente, ele é o resultado da ferramenta; decidido,
 * o resultado passa a ser o desfecho, que é o que o modelo lê, e o cartão fica em `decision`, que só a tela
 * lê. Tudo vem do servidor: o navegador só manda o id.
 */

export type ToolPart = Record<string, unknown> & { type: string };

export const isToolPart = (part: unknown): part is ToolPart => {
  const type = (part as { type?: unknown } | null)?.type;
  return type === "dynamic-tool" || (typeof type === "string" && type.startsWith("tool-"));
};

export const toolNameOf = (part: ToolPart) =>
  part.type === "dynamic-tool" ? String(part.toolName) : part.type.slice("tool-".length);

export const decisionOf = (part: unknown): AiDecision | null =>
  isToolPart(part) && typeof part.decision === "object" ? (part.decision as AiDecision | null) : null;

export const hasDecision = (parts: readonly unknown[]) =>
  parts.some((part) => decisionOf(part) !== null);

export type Request = Pick<AiDecision, "id" | "title" | "lines">;

/** O pedido que ainda espera a pessoa. */
export function requestOf(part: unknown): Request | null {
  if (!isToolPart(part) || part.state !== "output-available" || decisionOf(part)) return null;
  const { codigo, confirmacao_id: id, resumo } = readOutcomeText(part.output);
  if (codigo !== "confirmacao_pendente" || typeof id !== "string") return null;
  const { titulo, linhas } = (resumo ?? {}) as { titulo?: unknown; linhas?: unknown };
  return {
    id,
    title: String(titulo ?? ""),
    lines: Array.isArray(linhas) ? linhas.map(String) : [],
  };
}

/** A parte com este pedido, decidido ou não. */
export const partWith = (parts: readonly unknown[], confirmationId: string) =>
  parts.filter(isToolPart).find((part) => (requestOf(part) ?? decisionOf(part))?.id === confirmationId);

type Answered = { status: AiDecisionStatus; outcomeCode: string | null; outcome: Outcome };

/** O registro que o cartão abre depois. O endereço é da tela, montado pelo id. */
function recordOf(part: ToolPart, set: string | undefined, outcome: Outcome): AiDecision["record"] {
  const args = (part.input ?? {}) as Record<string, unknown>;
  const data = (outcome.kind === "ok" ? outcome.data : null) as { id?: unknown } | null;
  // O id desta é o de uma mensagem.
  if (toolNameOf(part) === "favoritar_mensagem") return null;
  if (set === "clientes") {
    const id = args.cliente_id ?? args.id ?? data?.id;
    return typeof id === "string" ? { kind: "customer", id } : null;
  }
  if (set === "atendimento") {
    const id = args.conversa_id ?? args.id;
    return typeof id === "string" ? { kind: "conversation", id } : null;
  }
  return null;
}

/** A mesma parte, com o desfecho no lugar do pedido. */
export function decidedPart(
  part: ToolPart,
  { status, outcomeCode, outcome }: Answered,
  set: string | undefined,
): ToolPart {
  const request = requestOf(part);
  if (!request) throw new Error("A parte não tem pedido pendente");
  const decision: AiDecision = {
    ...request,
    status,
    code: outcomeCode,
    at: new Date().toISOString(),
    record: recordOf(part, set, outcome),
  };
  const [stored] = storableParts([{ ...part, output: textForModel(outcome), decision }]);
  return stored as ToolPart;
}

export const replacePart = (parts: readonly unknown[], confirmationId: string, next: ToolPart) =>
  parts.map((part) => (requestOf(part)?.id === confirmationId ? next : part));
