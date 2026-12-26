import { type Scope, withScope } from "@/db/rls";
import { customer, customerTag, customField, tag } from "@/db/schema";
import type { DefinedTool } from "@/lib/tools/types";
import { seedConversation, seedMessage } from "./inbox-helpers";
import { phoneRow } from "./phone-helpers";

/** Um registro novo para cada escrita dos assistentes: uma ferramenta não vê o que a outra mudou. */

export type WriteTarget = {
  customerId: string;
  /** Já aplicada no cliente. */
  tagId: string;
  /** Um campo adicional que ninguém preencheu, com a chave que a tela pede para excluir. */
  fieldId: string;
  fieldKey: string;
  /** A conversa de um contato com o telefone do cliente, na fila. */
  conversationId: string;
  contactId: string;
  messageId: string;
  /** A de um contato que não é de ninguém. */
  strangerConversationId: string;
  strangerId: string;
};

export async function writeTarget(scope: Scope, tenantId: string, channelId: string, label = "Alvo") {
  const phone = phoneRow();
  const { customerId, tagId, field } = await withScope(scope, async (tx) => {
    const [person] = await tx
      .insert(customer)
      .values({ tenantId, name: `${label}-cliente`, ...phone })
      .returning();
    const [label_] = await tx
      .insert(tag)
      .values({ tenantId, name: `${label}-${crypto.randomUUID().slice(0, 8)}` })
      .returning();
    if (!person || !label_) throw new Error("alvo não criado");
    await tx.insert(customerTag).values({ tenantId, customerId: person.id, tagId: label_.id });
    const key = `campo_${crypto.randomUUID().slice(0, 8)}`;
    const [field] = await tx
      .insert(customField)
      .values({ tenantId, entity: "customer", key, label: `${label}-campo`, type: "text" })
      .returning();
    if (!field) throw new Error("alvo não criado");
    return { customerId: person.id, tagId: label_.id, field };
  });
  const known = await seedConversation(scope, channelId, { phone: phone.phoneNormalized, waName: `${label}-contato` });
  const stranger = await seedConversation(scope, channelId, { waName: `${label}-novo` });
  const message = await seedMessage(scope, { conversationId: known.id, channelId });
  return {
    customerId,
    tagId,
    fieldId: field.id,
    fieldKey: field.key,
    conversationId: known.id,
    contactId: known.contactId,
    messageId: message.id,
    strangerConversationId: stranger.id,
    strangerId: stranger.contactId,
  } satisfies WriteTarget;
}

/** Os argumentos de cada escrita. `assigneeId`: quem recebe a conversa. */
export const WRITE_ARGS: Record<string, (target: WriteTarget, assigneeId: string) => Record<string, unknown>> = {
  criar_cliente: () => ({ nome: "Cliente novo", telefone: phoneRow().phone }),
  atualizar_cliente: ({ customerId }) => ({ id: customerId, nome: "Nome novo" }),
  aplicar_etiqueta_no_cliente: ({ customerId, tagId }) => ({ cliente_id: customerId, etiqueta_id: tagId }),
  remover_etiqueta_do_cliente: ({ customerId, tagId }) => ({ cliente_id: customerId, etiqueta_id: tagId }),
  assumir_conversa: ({ conversationId }) => ({ id: conversationId }),
  atribuir_conversa: ({ conversationId }, assigneeId) => ({ id: conversationId, atendente_id: assigneeId }),
  mudar_situacao_da_conversa: ({ conversationId }) => ({ id: conversationId, situacao: "encerrada" }),
  favoritar_mensagem: ({ messageId }) => ({ id: messageId }),
  renomear_contato: ({ conversationId }) => ({ conversa_id: conversationId, nome: "Nome novo" }),
  vincular_contato_a_cliente: ({ conversationId, customerId }) => ({
    conversa_id: conversationId,
    cliente_id: customerId,
  }),
  salvar_contato_como_cliente: ({ strangerConversationId }) => ({
    conversa_id: strangerConversationId,
    nome: "Contato novo",
  }),
  excluir_cliente: ({ customerId }) => ({ cliente_id: customerId }),
  excluir_etiqueta: ({ tagId }) => ({ etiqueta_id: tagId }),
  excluir_campo_adicional: ({ fieldId }) => ({ campo_id: fieldId }),
};

/** O corpo que cada rota de escrita recebe da tela. */
const BODIES: Record<string, (target: WriteTarget, assigneeId: string) => unknown> = {
  criar_cliente: () => ({ name: "Cliente novo", phone: phoneRow().phone }),
  atualizar_cliente: () => ({ name: "Nome novo" }),
  atribuir_conversa: (_target, assigneeId) => ({ userId: assigneeId }),
  mudar_situacao_da_conversa: () => ({ status: "closed" }),
  favoritar_mensagem: () => ({ favorite: true }),
  renomear_contato: () => ({ name: "Nome novo" }),
  vincular_contato_a_cliente: ({ customerId }) => ({ customerId }),
  salvar_contato_como_cliente: () => ({ name: "Contato novo" }),
  excluir_campo_adicional: ({ fieldKey }) => ({ confirm: fieldKey }),
};

/** O mesmo pedido, feito direto na rota. */
export function screenRequest(
  tool: DefinedTool,
  { method, path }: { method: string; path: string },
  target: WriteTarget,
  assigneeId: string,
) {
  const stranger = tool.name === "salvar_contato_como_cliente";
  const url = path
    .replace("/customers/:id", `/customers/${target.customerId}`)
    .replace("/messages/:id", `/messages/${target.messageId}`)
    .replace("/conversations/:id", `/conversations/${stranger ? target.strangerConversationId : target.conversationId}`)
    .replace("/contacts/:id", `/contacts/${stranger ? target.strangerId : target.contactId}`)
    .replace(":tagId", target.tagId)
    .replace("/tags/:id", `/tags/${target.tagId}`)
    .replace("/custom-fields/:id", `/custom-fields/${target.fieldId}`);
  return { url, body: method === "GET" ? undefined : BODIES[tool.name]?.(target, assigneeId) };
}
