import type { AiScreen, AiScreenKind } from "@/lib/schemas/ai-chat";

/** Lista fechada: só o tipo e o id do registro aberto saem daqui, nunca nome nem texto da tela. */
const SCREENS: Array<[RegExp, AiScreenKind]> = [
  [/^\/app\/clientes\/([^/]+)\/?$/, "customer"],
  [/^\/app\/atendimento\/([^/]+)\/?$/, "conversation"],
  [/^\/app\/conhecimento\/([^/]+)(?:\/[^/]+)?\/?$/, "knowledge_base"],
];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** O registro aberto no endereço, se houver. */
export function screenOf(pathname: string): AiScreen | undefined {
  for (const [pattern, kind] of SCREENS) {
    const id = pattern.exec(pathname)?.[1];
    if (id && UUID.test(id)) return { kind, id };
  }
  return undefined;
}
