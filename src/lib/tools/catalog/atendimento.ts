import { z } from "zod";
import type { ChannelType } from "@/lib/channels/types";
import type { ConversationStatus, MessageStatus, MessageType } from "@/lib/inbox/constants";
import { defineTool } from "@/lib/tools/define-tool";
import { freeText, idField, limitField } from "@/lib/tools/fields";
import { ok, pickList, textForModel, thirdParty } from "@/lib/tools/outcome";

/**
 * Consultas do atendimento. É dado pessoal de terceiros: o conjunto só existe com o interruptor do
 * owner ligado. Quem vê qual conversa é da rota (`visibleConversation`). Telefone, mídia, nome de
 * arquivo e o cadastro vinculado não saem. Ler não marca como lida.
 */

const PAGE = 20;
/** Teto das mensagens de uma resposta, já cortadas e escapadas. O resultado dos aplicativos vai a ~150.000. */
const MESSAGES_MAX = 120_000;
const TABS = { fila: "queue", minhas: "mine", todas: "all" } as const;
export const STATUS = { aberta: "open", pendente: "pending", encerrada: "closed" } as const;

export const STATUS_LABELS: Record<ConversationStatus, string> = {
  open: "aberta",
  pending: "pendente",
  closed: "encerrada",
};
const CHANNEL_TYPES: Record<ChannelType, string> = {
  whatsapp_cloud: "WhatsApp oficial",
  whatsapp_qr: "WhatsApp por QR Code",
};
const MESSAGE_TYPES: Record<MessageType, string> = {
  text: "texto",
  image: "imagem",
  video: "vídeo",
  audio: "áudio",
  document: "documento",
  sticker: "figurinha",
  location: "localização",
  contacts: "contato",
  template: "modelo",
  interactive: "resposta de botão ou lista",
  unsupported: "não suportada",
};
const MESSAGE_STATUSES: Record<MessageStatus, string> = {
  queued: "na fila",
  sent: "enviada",
  delivered: "entregue",
  read: "lida",
  failed: "falhou",
};
const SENDERS: Record<string, string> = {
  contact: "contato",
  user: "equipe",
  device: "aparelho",
  system: "sistema",
};

export const conversationId = () => idField("Id de listar_conversas");
const cursorField = () =>
  z.string().min(1).max(200).optional().describe("proximo_cursor da resposta anterior (até 200 caracteres).");

export type Row = Record<string, unknown>;

const direction = (value: unknown) =>
  value === "in" ? "recebida" : value === "out" ? "enviada" : null;

const channelOf = (channel: unknown) => {
  const { id, name, type } = channel as Row;
  return { id, nome: name, tipo: CHANNEL_TYPES[type as ChannelType] ?? type };
};

/** Resposta sem o objeto esperado é erro, nunca campo vazio. */
export function objectIn(data: unknown, key: string): Row {
  const value = (data as Row | null)?.[key];
  if (typeof value !== "object" || value === null) {
    throw new Error(`A resposta da rota não traz "${key}"`);
  }
  return value as Row;
}

/** O que a lista e a ficha dizem de uma conversa. Nome, prévia, atendente e etiquetas são de terceiros. */
function conversationOf(item: Row) {
  const contact = item.contact as Row;
  const assignedTo = item.assignedTo as Row | null;
  return {
    data: {
      id: item.id,
      situacao: STATUS_LABELS[item.status as ConversationStatus] ?? item.status,
      numero: channelOf(item.channel),
      contato_identificado: contact.identified,
      sem_atendente: !assignedTo,
      nao_lidas: item.unreadCount,
      ultima_mensagem_em: item.lastMessageAt,
      ultima_mensagem: direction(item.lastMessageDirection),
    },
    text: {
      nome: contact.displayName ?? null,
      atendente: assignedTo?.name ?? null,
      etiquetas: pickList(item, "tags", ["id", "name"]).map(({ id, name }) => ({ id, nome: name })),
      previa: item.lastMessagePreview ?? null,
    },
  };
}

function messageOf(item: Row) {
  const reply = item.replyTo as Row | null;
  // Anexo da Cloud API sem legenda chega com o nome do arquivo no lugar do texto: o nome não sai.
  const fileName = (item.media as Row | null)?.name;
  const text = fileName && item.text === fileName ? null : (item.text ?? null);
  return {
    id: item.id,
    direcao: direction(item.direction),
    de: SENDERS[String(item.senderType)] ?? item.senderType,
    tipo: MESSAGE_TYPES[item.type as MessageType] ?? item.type,
    quando: item.createdAt,
    ...(item.status
      ? { situacao: MESSAGE_STATUSES[item.status as MessageStatus] ?? item.status }
      : {}),
    favorita: item.isFavorite,
    third_party_content: {
      texto: text,
      autor: (item.sender as Row | null)?.name ?? null,
      modelo: (item.template as Row | null)?.name ?? null,
      em_resposta_a: reply ? { id: reply.id, trecho: reply.preview } : null,
    },
  };
}

/** Quantas mensagens do começo da página cabem no teto da resposta. Ao menos uma. */
function fitting(items: unknown[]) {
  let total = 0;
  let count = 0;
  for (const item of items) {
    total += textForModel(ok(item)).length;
    if (total > MESSAGES_MAX) break;
    count += 1;
  }
  return Math.max(count, Math.min(items.length, 1));
}

/** A página por cursor das rotas do atendimento. */
function cursorPage(data: unknown, project: (item: Row) => unknown) {
  const list = (data as Row | null)?.items;
  const next = (data as Row | null)?.nextCursor;
  if (!Array.isArray(list) || next === undefined) {
    throw new Error("A resposta da rota não traz a página");
  }
  return {
    itens: (list as Row[]).map(project),
    tem_mais: next !== null,
    proximo_cursor: next,
    aviso: thirdParty(null).aviso,
  };
}

export const listarConversas = defineTool({
  name: "listar_conversas",
  set: "atendimento",
  category: "read",
  permission: "inbox:read",
  title: "Listar conversas",
  description:
    "Lista conversas do WhatsApp que a pessoa vê, da mais recente para a mais antiga: nome do contato, situação, número e prévia. Sem aba, traz a fila (sem atendente e não encerradas). Não traz telefone e não marca como lida.",
  input: {
    aba: z
      .enum(["fila", "minhas", "todas"])
      .optional()
      .describe("Padrão fila. 'todas' exige permissão de supervisão."),
    situacao: z.enum(["aberta", "pendente", "encerrada"]).optional().describe("Só nesta situação."),
    nao_lidas: z.boolean().optional().describe("true: só com mensagem não lida."),
    numero_id: idField("Id de listar_numeros_de_whatsapp").optional(),
    busca: freeText("Trecho do nome ou telefone do contato", 100).optional(),
    cursor: cursorField(),
    limite: limitField(50),
  },
  routes: { conversas: { method: "GET", path: "/api/inbox/conversations" } },
  async execute(ctx, args) {
    const response = await ctx.call("conversas", {
      query: {
        tab: args.aba && TABS[args.aba],
        status: args.situacao && STATUS[args.situacao],
        unread: args.nao_lidas,
        channelId: args.numero_id,
        q: args.busca,
        cursor: args.cursor,
        limit: args.limite ?? PAGE,
      },
    });
    if (!response.ok) return response.failure;
    return ok(
      cursorPage(response.data, (item) => {
        const { data, text } = conversationOf(item);
        return { ...data, third_party_content: text };
      }),
    );
  },
});

export const lerConversa = defineTool({
  name: "ler_conversa",
  set: "atendimento",
  category: "read",
  permission: "inbox:read",
  title: "Ler conversa",
  description:
    "Lê uma conversa: situação, número, atendente, nomes do contato, vínculo com cliente ou equipe e a janela de 24 horas. Não traz telefone nem mensagens (use ler_mensagens) e não marca como lida.",
  input: { id: conversationId() },
  routes: {
    conversa: { method: "GET", path: "/api/inbox/conversations/:id", params: { id: "uuid" } },
  },
  async execute(ctx, args) {
    const response = await ctx.call("conversa", { params: { id: args.id } });
    if (!response.ok) return response.failure;

    const item = objectIn(response.data, "conversation");
    const contact = objectIn(response.data, "contact");
    const link = objectIn(response.data, "link");
    const window = objectIn(response.data, "window");
    const { data, text } = conversationOf(item);
    // Sem `customer:read` a rota devolve o cliente sem nome: nem o id dele sai.
    const customer = link.kind === "customer" ? (link.customer as Row) : null;

    return ok({
      ...data,
      criada_em: item.createdAt,
      encerrada_em: item.closedAt,
      vinculo: link.kind === "customer" ? "cliente" : link.kind === "member" ? "equipe" : "nenhum",
      ...(customer?.name ? { cliente_id: customer.id } : {}),
      janela_de_24h: window.applies
        ? { aberta: window.open, fecha_em: window.expiresAt }
        : "não se aplica",
      ...thirdParty({
        ...text,
        nome_dado_pela_equipe: contact.name ?? null,
        nome_no_whatsapp: contact.waName ?? null,
      }),
    });
  },
});

export const lerMensagens = defineTool({
  name: "ler_mensagens",
  set: "atendimento",
  category: "read",
  permission: "inbox:read",
  title: "Ler mensagens",
  description:
    "Lê as mensagens de uma conversa, da mais nova para a mais antiga, 20 por vez (até 50) e 2.000 caracteres cada (página muito grande vem com menos). De anexo traz só o tipo e a legenda, nunca o arquivo. Não marca como lida.",
  input: { id: conversationId(), cursor: cursorField(), limite: limitField(50) },
  routes: {
    mensagens: {
      method: "GET",
      path: "/api/inbox/conversations/:id/messages",
      params: { id: "uuid" },
    },
  },
  async execute(ctx, args) {
    const read = (limit: number) =>
      ctx.call("mensagens", { params: { id: args.id }, query: { before: args.cursor, limit } });

    let response = await read(args.limite ?? PAGE);
    if (!response.ok) return response.failure;
    let page = cursorPage(response.data, messageOf);

    // Pede à rota uma página menor, para o cursor continuar certo: nenhuma mensagem é pulada.
    const count = fitting(page.itens);
    if (count < page.itens.length) {
      response = await read(count);
      if (!response.ok) return response.failure;
      page = cursorPage(response.data, messageOf);
    }
    return ok(page);
  },
});

export const listarConversasDoContato = defineTool({
  name: "listar_conversas_do_contato",
  set: "atendimento",
  category: "read",
  permission: "inbox:read",
  title: "Outras conversas do contato",
  description:
    "Lista as outras conversas do mesmo contato, em outros números, só as que a pessoa vê: situação, número e datas. A conversa informada não entra. Não altera nada.",
  input: { id: conversationId() },
  routes: {
    relacionadas: {
      method: "GET",
      path: "/api/inbox/conversations/:id/related",
      params: { id: "uuid" },
    },
  },
  async execute(ctx, args) {
    const response = await ctx.call("relacionadas", { params: { id: args.id } });
    if (!response.ok) return response.failure;

    const fields = ["id", "status", "channel", "lastMessageAt", "createdAt"];
    return ok({
      itens: pickList(response.data, "items", fields).map((item) => ({
        id: item.id,
        situacao: STATUS_LABELS[item.status as ConversationStatus] ?? item.status,
        numero: channelOf(item.channel),
        ultima_mensagem_em: item.lastMessageAt,
        criada_em: item.createdAt,
      })),
    });
  },
});

export const ATENDIMENTO = [listarConversas, lerConversa, lerMensagens, listarConversasDoContato];
