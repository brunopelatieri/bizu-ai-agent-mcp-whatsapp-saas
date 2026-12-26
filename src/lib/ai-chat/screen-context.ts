import type { HistoryMessage } from "@/lib/ai/ui-stream";
import type { AiScreen, AiScreenKind, AiToolSet } from "@/lib/schemas/ai-chat";

/**
 * A tela em que a pessoa está, dita ao modelo junto da pergunta. Do navegador vêm só um tipo da lista
 * fechada e um id; a frase é daqui. É pista, não acesso: o registro é lido pela ferramenta, que confere
 * a permissão. Não é gravada na conversa.
 */
const SCREENS: Record<AiScreenKind, { area: AiToolSet; where: string }> = {
  customer: { area: "clientes", where: "na tela de um cliente" },
  conversation: { area: "atendimento", where: "na tela de uma conversa do atendimento" },
  knowledge_base: { area: "conhecimento", where: "na tela de uma base de conhecimento" },
};

/** `null` quando o turno não tem como ler aquele registro. */
function screenLine(screen: AiScreen | undefined, areas: readonly AiToolSet[]) {
  if (!screen || !areas.includes(SCREENS[screen.kind].area)) return null;
  return `[Informação do sistema: a pessoa está ${SCREENS[screen.kind].where}, id ${screen.id}. Use este id se a pergunta for sobre esse registro.]`;
}

/** Junta a linha à pergunta deste turno, no pedido ao modelo. */
export function withScreen(
  messages: HistoryMessage[],
  screen: AiScreen | undefined,
  areas: readonly AiToolSet[] = [],
): HistoryMessage[] {
  const text = screenLine(screen, areas);
  const question = messages.map(({ role }) => role).lastIndexOf("user");
  if (!text || question < 0) return messages;

  return messages.map((message, index) =>
    index === question ? { ...message, parts: [...message.parts, { type: "text", text }] } : message,
  );
}
