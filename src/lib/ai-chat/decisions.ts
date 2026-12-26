import { randomUUID } from "node:crypto";
import { logError } from "@/api/log";
import { liveAuthority, type TurnAuthority } from "@/lib/ai-chat/authority";
import { decidedPart, type ToolPart, toolNameOf } from "@/lib/ai-chat/decision-parts";
import {
  abandonTurn,
  confirmationOf,
  finishDecision,
  refuseRequest,
  takeDecision,
} from "@/lib/ai-chat/thread-store";
import { accessOf, principalOf } from "@/lib/ai-chat/tools";
import { AiError } from "@/lib/ai/errors";
import { TOOLS } from "@/lib/tools/catalog";
import { confirmationStore } from "@/lib/tools/confirmation-store";
import { type ClickResult, confirmByClick, outcomeOfEnd } from "@/lib/tools/registry";

/**
 * O clique da pessoa no cartão (C14, C31): o único jeito de uma escrita sair do chat. O corpo é vazio. A
 * ferramenta e os argumentos saem da mensagem gravada, e o acesso é o de agora.
 *
 * Enquanto a ferramenta roda, a conversa fica tomada como em um turno: nada mais entra nela, e nenhuma
 * transação fica aberta esperando.
 */

export type Click = TurnAuthority & { threadId: string; confirmationId: string };

async function decide(click: Click, part: ToolPart, access: ReturnType<typeof accessOf>): Promise<ClickResult> {
  const name = toolNameOf(part);
  const tool = TOOLS.find((item) => item.name === name);
  if (tool?.category !== "write") {
    // Ferramenta que saiu do sistema depois do pedido.
    const end = await confirmationStore.close(confirmationOf(click, part));
    return { ...end, outcome: outcomeOfEnd(end), ran: false };
  }

  return confirmByClick({
    confirmationId: click.confirmationId,
    tool,
    args: part.input,
    env: { principal: principalOf(click, click.threadId), access },
  });
}

/** `continues`: este clique liberou uma continuação. O de uma aba atrasada só lê o que já foi feito. */
export async function confirmRequest(click: Click): Promise<{ part: ToolPart; continues: boolean }> {
  const { tenantId, userId, threadId, confirmationId } = click;
  const live = await liveAuthority(click);
  if (!live) throw new AiError("AI_DISABLED");

  const turn = { tenantId, userId, threadId, turnId: randomUUID() };
  const taken = await takeDecision(turn, confirmationId);
  // O segundo clique recebe o que o primeiro fez.
  if (taken.decided) return { part: taken.part, continues: false };

  let result: ClickResult;
  try {
    result = await decide(click, taken.part, accessOf(live));
  } catch (error) {
    await abandonTurn(turn).catch((cause: unknown) => logError("Falha ao soltar a conversa", cause));
    throw error;
  }

  const part = decidedPart(taken.part, result, setOf(taken.part));
  await finishDecision(turn, taken.messageId, confirmationId, part);
  return { part, continues: true };
}

/** **Cancelar**: nada roda, e o modelo não é chamado. */
export const refuseDecision = ({ tenantId, userId, threadId, confirmationId }: Omit<Click, "sessionId">) =>
  refuseRequest({ tenantId, userId }, threadId, confirmationId);

const setOf = (part: ToolPart) => TOOLS.find(({ name }) => name === toolNameOf(part))?.set;
