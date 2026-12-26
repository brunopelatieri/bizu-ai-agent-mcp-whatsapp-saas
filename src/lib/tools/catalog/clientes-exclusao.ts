import {
  customerDeletionImpact,
  customFieldDeletionImpact,
  tagDeletionImpact,
} from "@/lib/format/deletion-impact";
import { formatPhoneForDisplay } from "@/lib/phone/br";
import { FIELDS_ROUTE } from "@/lib/tools/catalog/campos";
import { customerIn } from "@/lib/tools/catalog/clientes";
import { defineTool } from "@/lib/tools/define-tool";
import { idField } from "@/lib/tools/fields";
import { pickList } from "@/lib/tools/outcome";

/**
 * Pedidos de exclusão. O assistente só pede: nenhuma rota daqui escreve, e o `DELETE` de `approval.route` é
 * o que a pessoa executa ao aprovar. As permissões são as da exclusão na tela, mais a de ler o registro.
 */

const HOURLY = 20;
const byId = { id: "uuid" } as const;
const ASKS = "Não exclui: abre um pedido que só a pessoa aprova, na tela do Bizu.";

const dayOf = (iso: unknown) =>
  new Date(String(iso)).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });

const inList = (data: unknown, key: string, fields: readonly string[], id: string) =>
  pickList(data, key, ["id", ...fields]).find((item) => item.id === id) ?? null;

export const excluirCliente = defineTool({
  name: "excluir_cliente",
  set: "clientes",
  category: "delete",
  permission: ["customer:delete", "customer:read"],
  hourlyLimit: HOURLY,
  title: "Pedir exclusão de cliente",
  description: `Pede a exclusão de um cliente, com as conversas de WhatsApp e o acesso ao portal. ${ASKS}`,
  input: { cliente_id: idField("Id de buscar_clientes") },
  routes: { cliente: { method: "GET", path: "/api/customers/:id", params: byId } },
  approval: {
    action: "Excluir o cliente",
    route: { method: "DELETE", path: "/api/customers/:id", params: byId },
    target: {
      type: "customer",
      route: "cliente",
      read(data) {
        const { name, updatedAt, conversationCount, phoneNormalized, createdAt } = customerIn(data);
        const phone = phoneNormalized ? formatPhoneForDisplay(String(phoneNormalized)) : "não informado";
        return {
          label: String(name),
          impact: customerDeletionImpact(Number(conversationCount ?? 0)),
          details: [`Telefone: ${phone}`, `Cadastrado em ${dayOf(createdAt)}`],
          state: { name, updatedAt, conversationCount, phoneNormalized, createdAt },
        };
      },
    },
  },
  execute: (ctx, args) => ctx.requestApproval(args.cliente_id),
});

export const excluirEtiqueta = defineTool({
  name: "excluir_etiqueta",
  set: "clientes",
  category: "delete",
  permission: ["tag:manage", "customer:read"],
  hourlyLimit: HOURLY,
  title: "Pedir exclusão de etiqueta",
  description: `Pede a exclusão de uma etiqueta da organização, que sai de todos os clientes. ${ASKS} Para tirar de um cliente só, use remover_etiqueta_do_cliente.`,
  input: { etiqueta_id: idField("Id de listar_etiquetas") },
  routes: { etiquetas: { method: "GET", path: "/api/tags" } },
  approval: {
    action: "Excluir a etiqueta",
    route: { method: "DELETE", path: "/api/tags/:id", params: byId },
    target: {
      type: "tag",
      route: "etiquetas",
      read(data, id) {
        const tag = inList(data, "tags", ["name", "usage"], id);
        if (!tag) return null;
        const { name, usage } = tag;
        return {
          label: String(name),
          impact: [tagDeletionImpact(Number(usage ?? 0))],
          state: { name, usage },
        };
      },
    },
  },
  execute: (ctx, args) => ctx.requestApproval(args.etiqueta_id),
});

export const excluirCampoAdicional = defineTool({
  name: "excluir_campo_adicional",
  set: "clientes",
  category: "delete",
  permission: ["custom_field:manage", "customer:read"],
  hourlyLimit: HOURLY,
  title: "Pedir exclusão de campo adicional",
  description: `Pede a exclusão de um campo adicional e do valor dele em todos os clientes. ${ASKS}`,
  input: { campo_id: idField("Id de listar_campos_adicionais") },
  routes: { campos: FIELDS_ROUTE },
  approval: {
    action: "Excluir o campo adicional",
    route: { method: "DELETE", path: "/api/custom-fields/:id", params: byId },
    target: {
      type: "custom_field",
      route: "campos",
      query: { archived: "all", usage: true },
      read(data, id) {
        const field = inList(data, "fields", ["key", "label", "type", "archived", "usage"], id);
        if (!field) return null;
        const { id: _id, ...state } = field;
        return {
          label: String(field.label),
          impact: [customFieldDeletionImpact(Number(field.usage ?? 0))],
          state,
          // A rota exige a chave do campo, que na tela a pessoa digita.
          body: { confirm: field.key },
        };
      },
    },
  },
  execute: (ctx, args) => ctx.requestApproval(args.campo_id),
});

export const CLIENTES_EXCLUSAO = [excluirCliente, excluirEtiqueta, excluirCampoAdicional];
