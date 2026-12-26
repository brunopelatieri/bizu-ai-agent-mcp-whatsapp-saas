import { z } from "zod";
import type { ConversationStatus } from "@/lib/inbox/constants";
import { conversationId, objectIn, type Row, STATUS, STATUS_LABELS } from "@/lib/tools/catalog/atendimento";
import {
  customFieldsInput,
  customFieldsPatch,
  FIELDS_ROUTE,
  fieldDefs,
  newCustomerLines,
  TAGS_ROUTE,
} from "@/lib/tools/catalog/campos";
import { createdCustomer } from "@/lib/tools/catalog/clientes-escrita";
import { defineTool } from "@/lib/tools/define-tool";
import { toolError } from "@/lib/tools/errors";
import { confirmationField, freeText, idField } from "@/lib/tools/fields";
import { ok, pickList, quoted, thirdParty } from "@/lib/tools/outcome";
import type { Outcome, ToolContext } from "@/lib/tools/types";

/**
 * Escrita no atendimento. Nada aqui envia mensagem. O contato é sempre alcançado por uma conversa que a
 * pessoa vê: o id dele não entra nem sai.
 */

const ID = { id: "uuid" } as const;
const CONVERSATION = { method: "GET", path: "/api/inbox/conversations/:id", params: ID } as const;

const statusLabel = (status: unknown) => STATUS_LABELS[status as ConversationStatus] ?? String(status);
const nameOr = (name: unknown, fallback: string) => (name ? quoted(name) : fallback);

type Found = { failure: Outcome } | { conversation: Row; contact: Row; link: Row; label: string };

/** A conversa e o contato dela agora. `label` identifica a conversa no resumo, sem telefone. */
async function readConversation(ctx: Pick<ToolContext<"conversa">, "call">, id: string): Promise<Found> {
  const response = await ctx.call("conversa", { params: { id } });
  if (!response.ok) return { failure: response.failure };
  const conversation = objectIn(response.data, "conversation");
  const contact = objectIn(response.data, "contact");
  const channel = objectIn(conversation, "channel");
  return {
    conversation,
    contact,
    link: objectIn(response.data, "link"),
    label: `a conversa com ${nameOr(contact.displayName, "contato sem nome")} em ${quoted(channel.name)}`,
  };
}

export const assumirConversa = defineTool({
  name: "assumir_conversa",
  set: "atendimento",
  category: "write",
  additive: true,
  permission: ["inbox:reply", "inbox:read"],
  title: "Assumir conversa",
  description:
    "Põe a pessoa como atendente de uma conversa da fila. Se já é dela, nada muda; se é de outro atendente, é recusado. Não envia mensagem.",
  input: { id: conversationId() },
  routes: {
    assumir: { method: "POST", path: "/api/inbox/conversations/:id/claim", params: ID },
  },
  preview: {
    routes: { conversa: CONVERSATION },
    async describe(ctx, args) {
      const found = await readConversation(ctx, args.id);
      if ("failure" in found) return found.failure;
      return { title: `Assumir ${found.label}`, lines: ["Atendente: você"] };
    },
  },
  async execute(ctx, args) {
    const response = await ctx.call("assumir", { params: { id: args.id } });
    if (!response.ok) return response.failure;
    return ok({ id: args.id, assumida: true });
  },
});

export const atribuirConversa = defineTool({
  name: "atribuir_conversa",
  set: "atendimento",
  category: "write",
  permission: ["inbox:assign", "inbox:read"],
  confirmation: "token",
  title: "Atribuir conversa",
  description:
    "Passa a conversa para outro atendente ou a devolve à fila. Sem atendente_id nem devolver_a_fila, só lista quem pode receber. Pede confirmação: a primeira chamada só devolve o resumo.",
  input: {
    id: conversationId(),
    atendente_id: idField("Id em pode_receber, da resposta sem este campo").optional(),
    devolver_a_fila: z.boolean().optional().describe("true: tira o atendente."),
    confirmacao: confirmationField(),
  },
  routes: {
    conversa: CONVERSATION,
    atendentes: { method: "GET", path: "/api/inbox/assignees" },
    atribuir: { method: "POST", path: "/api/inbox/conversations/:id/assign", params: ID },
  },
  async execute(ctx, args) {
    if (args.atendente_id && args.devolver_a_fila) {
      return toolError("entrada_invalida", { motivo: "Escolha um atendente ou a fila, não os dois." });
    }
    const found = await readConversation(ctx, args.id);
    if ("failure" in found) return found.failure;
    const assignees = await ctx.call("atendentes");
    if (!assignees.ok) return assignees.failure;

    const people = pickList(assignees.data, "users", ["id", "name"]);
    const next = people.find(({ id }) => id === args.atendente_id);
    if (!next && !args.devolver_a_fila) {
      const list = people.map(({ id, name }) => ({ id, third_party_content: { nome: name } }));
      const content = { pode_receber: list, aviso: thirdParty(null).aviso };
      return args.atendente_id
        ? toolError("nao_encontrado", { motivo: "Esta pessoa não atende conversas.", ...content })
        : ok({ nada_alterado: true, ...content });
    }

    const current = found.conversation.assignedTo as Row | null;
    const pending = await ctx.requireConfirmation(
      args,
      {
        title: next ? `Passar ${found.label} para outro atendente` : `Devolver ${found.label} à fila`,
        lines: [
          `Atendente: de ${nameOr(current?.name, "ninguém")} para ${next ? quoted(next.name) : "ninguém (fila)"}`,
        ],
      },
      { state: { from: current?.id ?? null, contact: found.contact.id, to: next?.name ?? null } },
    );
    if (pending) return pending;

    const response = await ctx.call("atribuir", {
      params: { id: args.id },
      body: { userId: next?.id ?? null },
    });
    if (!response.ok) return response.failure;
    return ok({ id: args.id, na_fila: !next });
  },
});

export const mudarSituacaoDaConversa = defineTool({
  name: "mudar_situacao_da_conversa",
  set: "atendimento",
  category: "write",
  permission: ["inbox:reply", "inbox:read"],
  confirmation: "token",
  title: "Mudar situação da conversa",
  description:
    "Encerra, deixa pendente ou reabre uma conversa. O atendente não muda e nada é enviado ao contato. Pede confirmação: a primeira chamada só devolve o resumo.",
  input: {
    id: conversationId(),
    situacao: z.enum(["aberta", "pendente", "encerrada"]).describe("A situação nova."),
    confirmacao: confirmationField(),
  },
  routes: {
    conversa: CONVERSATION,
    mudar: { method: "POST", path: "/api/inbox/conversations/:id/status", params: ID },
  },
  async execute(ctx, args) {
    const found = await readConversation(ctx, args.id);
    if ("failure" in found) return found.failure;
    const { status } = found.conversation;

    const pending = await ctx.requireConfirmation(
      args,
      {
        title: `Mudar a situação de ${found.label.replace(/^a conversa/, "conversa")}`,
        lines: [`Situação: de ${statusLabel(status)} para ${args.situacao}`],
      },
      { state: { status, contact: found.contact.id } },
    );
    if (pending) return pending;

    const response = await ctx.call("mudar", {
      params: { id: args.id },
      body: { status: STATUS[args.situacao] },
    });
    if (!response.ok) return response.failure;
    return ok({ id: args.id, situacao: args.situacao });
  },
});

/** Só liga a estrela: tirar deixa a limpeza automática apagar a mensagem, e isso não é acrescentar. */
export const favoritarMensagem = defineTool({
  name: "favoritar_mensagem",
  set: "atendimento",
  category: "write",
  additive: true,
  permission: ["inbox:reply", "inbox:read"],
  title: "Favoritar mensagem",
  description:
    "Marca uma mensagem com estrela, para a equipe achar depois e a limpeza automática não a apagar. A estrela só sai pela tela.",
  input: { id: idField("Id de ler_mensagens") },
  routes: {
    favoritar: { method: "PUT", path: "/api/inbox/messages/:id/favorite", params: ID },
  },
  preview: {
    // Não há rota que leia uma mensagem só: o cartão diz o que muda, e não de qual mensagem.
    routes: {},
    describe: async (_ctx, args) => ({
      title: "Marcar uma mensagem do atendimento com estrela",
      lines: [`Mensagem: ${args.id}`, "A limpeza automática não apaga mensagem com estrela, e ela só sai pela tela."],
    }),
  },
  async execute(ctx, args) {
    const response = await ctx.call("favoritar", { params: { id: args.id }, body: { favorite: true } });
    if (!response.ok) return response.failure;
    return ok({ id: args.id, favorita: true });
  },
});

export const renomearContato = defineTool({
  name: "renomear_contato",
  set: "atendimento",
  category: "write",
  permission: ["inbox:reply", "inbox:read"],
  confirmation: "token",
  title: "Renomear contato",
  description:
    "Muda o nome que a equipe deu ao contato de uma conversa, ou apaga esse nome. Não muda o cadastro do cliente. Pede confirmação: a primeira chamada só devolve o resumo.",
  input: {
    conversa_id: conversationId(),
    nome: freeText("Nome novo", 120).optional(),
    limpar: z.array(z.enum(["nome"])).max(1).optional().describe("O que apagar (até 1)."),
    confirmacao: confirmationField(),
  },
  routes: {
    conversa: CONVERSATION,
    renomear: { method: "PATCH", path: "/api/inbox/contacts/:id", params: ID },
  },
  async execute(ctx, args) {
    const clears = Boolean(args.limpar?.length);
    if (clears === (args.nome !== undefined)) {
      return toolError("entrada_invalida", { motivo: "Envie nome, ou limpar com nome, e só um dos dois." });
    }
    const found = await readConversation(ctx, args.conversa_id);
    if ("failure" in found) return found.failure;
    const { contact } = found;

    const pending = await ctx.requireConfirmation(
      args,
      {
        title: `Renomear o contato d${found.label}`,
        lines: [
          `Nome dado pela equipe: de ${nameOr(contact.name, "vazio")} para ${nameOr(args.nome, "vazio")}`,
        ],
      },
      { state: { contact: contact.id, name: contact.name ?? null } },
    );
    if (pending) return pending;

    const response = await ctx.call("renomear", {
      params: { id: String(contact.id) },
      body: { name: args.nome ?? null },
    });
    if (!response.ok) return response.failure;
    return ok({ conversa_id: args.conversa_id, renomeado: true });
  },
});

/** Com quem o contato está ligado agora: o id para o estado, o texto para o resumo. */
function linkedTo(link: Row) {
  if (link.kind === "customer") {
    const { id, name } = link.customer as Row;
    return { id, text: `cliente ${nameOr(name, "sem nome")}` };
  }
  if (link.kind === "member") {
    const { id, name } = link.user as Row;
    return { id, text: `pessoa da equipe ${nameOr(name, "sem nome")}` };
  }
  return { id: null, text: "ninguém" };
}

export const vincularContatoACliente = defineTool({
  name: "vincular_contato_a_cliente",
  set: "atendimento",
  category: "write",
  permission: ["inbox:reply", "inbox:read", "customer:update", "customer:read"],
  confirmation: "token",
  title: "Vincular contato a cliente",
  description:
    "Liga o contato de uma conversa a um cliente com o mesmo telefone, ou desfaz a ligação. Sem cliente_id nem desvincular, só lista os clientes possíveis. Pede confirmação: a primeira chamada só devolve o resumo.",
  input: {
    conversa_id: conversationId(),
    cliente_id: idField("Id em clientes_possiveis, da resposta sem este campo").optional(),
    desvincular: z.boolean().optional().describe("true: desfaz a ligação atual."),
    confirmacao: confirmationField(),
  },
  routes: {
    conversa: CONVERSATION,
    candidatos: { method: "GET", path: "/api/inbox/contacts/:id/candidates", params: ID },
    vincular: { method: "POST", path: "/api/inbox/contacts/:id/link", params: ID },
  },
  async execute(ctx, args) {
    if (args.cliente_id && args.desvincular) {
      return toolError("entrada_invalida", { motivo: "Escolha um cliente ou desvincular, não os dois." });
    }
    const found = await readConversation(ctx, args.conversa_id);
    if ("failure" in found) return found.failure;
    const params = { id: String(found.contact.id) };

    let next: Row | undefined;
    if (!args.desvincular) {
      const candidates = await ctx.call("candidatos", { params });
      if (!candidates.ok) return candidates.failure;
      const customers = pickList(candidates.data, "customers", ["id", "name"]);
      next = customers.find(({ id }) => id === args.cliente_id);
      if (!next) {
        const list = customers.map(({ id, name }) => ({ id, third_party_content: { nome: name } }));
        const content = { clientes_possiveis: list, aviso: thirdParty(null).aviso };
        return args.cliente_id
          ? toolError("nao_encontrado", {
              motivo: "Este cliente não tem o telefone do contato. Outra ligação é feita na tela.",
              ...content,
            })
          : ok({ nada_alterado: true, ...content });
      }
    }

    const current = linkedTo(found.link);
    if (args.desvincular && current.id === null) {
      return toolError("nao_encontrado", { motivo: "O contato não está ligado a ninguém." });
    }
    const pending = await ctx.requireConfirmation(
      args,
      {
        title: `${next ? "Ligar" : "Desligar"} o contato d${found.label}`,
        lines: [`Ligado a: de ${current.text} para ${next ? `cliente ${quoted(next.name)}` : "ninguém"}`],
      },
      { state: { contact: params.id, from: current.id, to: next?.name ?? null } },
    );
    if (pending) return pending;

    const response = await ctx.call("vincular", {
      params,
      body: next ? { customerId: next.id } : { customerId: null, userId: null },
    });
    if (!response.ok) return response.failure;
    return ok({ conversa_id: args.conversa_id, ...(next ? { cliente_id: next.id } : { desvinculado: true }) });
  },
});

export const salvarContatoComoCliente = defineTool({
  name: "salvar_contato_como_cliente",
  set: "atendimento",
  category: "write",
  permission: ["inbox:reply", "inbox:read", "customer:create", "customer:read"],
  title: "Salvar contato como cliente",
  description:
    "Cadastra como cliente o contato de uma conversa, com o telefone do WhatsApp, e liga os dois. Recusa se o contato já está ligado a alguém ou se o telefone já é de outro cliente. Não envia mensagem.",
  input: {
    conversa_id: conversationId(),
    nome: freeText("Nome", 120),
    email: freeText("E-mail", 254).optional(),
    etiquetas: z
      .array(idField("Id de listar_etiquetas"))
      .max(20)
      .optional()
      .describe("Etiquetas do cliente (até 20)."),
    campos: customFieldsInput().optional(),
  },
  routes: {
    conversa: CONVERSATION,
    campos: FIELDS_ROUTE,
    salvar: { method: "POST", path: "/api/inbox/contacts/:id/customer", params: ID },
  },
  preview: {
    routes: { conversa: CONVERSATION, campos: FIELDS_ROUTE, etiquetas: TAGS_ROUTE },
    async describe(ctx, args) {
      const found = await readConversation(ctx, args.conversa_id);
      if ("failure" in found) return found.failure;
      const lines = await newCustomerLines(ctx, args);
      return Array.isArray(lines)
        ? {
            title: `Criar um cliente com o contato d${found.label}`,
            lines: [...lines, "Telefone: o do WhatsApp do contato"],
          }
        : lines;
    },
  },
  async execute(ctx, args) {
    const found = await readConversation(ctx, args.conversa_id);
    if ("failure" in found) return found.failure;
    let customFields: ReturnType<typeof customFieldsPatch> | undefined;
    if (args.campos) {
      const fields = await ctx.call("campos");
      if (!fields.ok) return fields.failure;
      customFields = customFieldsPatch(fieldDefs(fields.data), args.campos);
    }

    const response = await ctx.call("salvar", {
      params: { id: String(found.contact.id) },
      body: { name: args.nome, email: args.email, tagIds: args.etiquetas, customFields },
    });
    return response.ok ? createdCustomer(response.data) : response.failure;
  },
});

export const ATENDIMENTO_ESCRITA = [
  assumirConversa,
  atribuirConversa,
  mudarSituacaoDaConversa,
  favoritarMensagem,
  renomearContato,
  vincularContatoACliente,
  salvarContatoComoCliente,
];
