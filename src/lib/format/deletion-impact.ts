import { conversationsLabel } from "@/lib/format/conversations";

/** O que sai junto em cada exclusão: o mesmo texto no diálogo da tela e no pedido de um assistente. */

type Subject = { one: string; many: string };
const CUSTOMER: Subject = { one: "cliente", many: "clientes" };

const usageLabel = (usage: number, { one, many }: Subject) => `${usage} ${usage === 1 ? one : many}`;

/** A saída da organização e o que ela leva. Em duas frases: a tela destaca a segunda. */
export const customerDeletionImpact = (conversations: number | null | undefined, name = "O cliente") =>
  [
    `${name} sai desta organização e perde o acesso ao portal na hora.`,
    conversations
      ? `${conversationsLabel(conversations)} de WhatsApp, com as mensagens e os arquivos, serão apagadas sem volta.`
      : "As conversas e os arquivos do atendimento ligados a este cliente também são apagados, sem volta.",
  ] as const;

export const tagDeletionImpact = (usage: number, subject = CUSTOMER) =>
  usage > 0
    ? `Ela será tirada de ${usageLabel(usage, subject)}. Isso não pode ser desfeito.`
    : `Nenhum ${subject.one} usa esta etiqueta. Isso não pode ser desfeito.`;

export const customFieldDeletionImpact = (usage: number, subject = CUSTOMER) =>
  `${
    usage > 0
      ? `O valor será apagado de ${usageLabel(usage, subject)}.`
      : `Nenhum ${subject.one} tem valor neste campo.`
  } Isso não pode ser desfeito. Para apenas esconder o campo, arquive.`;
