import { z } from "zod";
import type { CustomFieldDef, CustomFieldValues } from "@/lib/crm/values";
import { displayCustomFieldValue } from "@/lib/crm/values";
import { CUSTOMER_STATUS_LABELS, type CustomerStatus } from "@/lib/tenant/customer-constants";
import { defineTool } from "@/lib/tools/define-tool";
import { freeText, idField, pageField } from "@/lib/tools/fields";
import { maskDocument, ok, pickList, routePage, thirdParty } from "@/lib/tools/outcome";

/**
 * Clientes e leads da organização. É dado pessoal de terceiros: o conjunto só existe com o interruptor do
 * owner ligado (`src/lib/mcp/sets.ts`). Telefone, e-mail e o documento inteiro não saem.
 */

const STATUS = { lead: "lead", ativo: "active", bloqueado: "blocked" } as const;

export const statusLabel = (status: unknown) =>
  CUSTOMER_STATUS_LABELS[status as CustomerStatus] ?? String(status);

/** Só id e nome. Vai em `third_party_content`: a importação cria etiqueta a partir da planilha. */
export const tagsOf = (customer: Record<string, unknown>) =>
  pickList(customer, "tags", ["id", "name"]).map(({ id, name }) => ({ id, nome: name }));

/** A ficha na resposta da rota. Resposta sem ela é erro, nunca ficha vazia. */
export function customerIn(data: unknown): Record<string, unknown> {
  const customer = (data as { customer?: unknown } | null)?.customer;
  if (typeof customer !== "object" || customer === null) throw new Error("A resposta não traz o cliente");
  return customer as Record<string, unknown>;
}

export const buscarClientes = defineTool({
  name: "buscar_clientes",
  set: "clientes",
  category: "read",
  permission: "customer:read",
  title: "Buscar clientes",
  description:
    "Busca clientes e leads, 20 por página: id, nome, situação e etiquetas. A busca casa com nome, e-mail, telefone ou documento. Não traz telefone nem e-mail, e não altera nada.",
  input: {
    busca: freeText("Trecho do nome, e-mail, telefone ou documento", 100).optional(),
    situacao: z.enum(["lead", "ativo", "bloqueado"]).optional().describe("Só os clientes nesta situação."),
    etiquetas: z
      .array(idField("Id de listar_etiquetas"))
      .max(20)
      .optional()
      .describe("Quem tem qualquer uma destas etiquetas (até 20)."),
    pagina: pageField(),
  },
  routes: { clientes: { method: "GET", path: "/api/customers" } },
  async execute(ctx, args) {
    const response = await ctx.call("clientes", {
      query: {
        q: args.busca,
        status: args.situacao && STATUS[args.situacao],
        tags: args.etiquetas?.join(","),
        page: args.pagina,
      },
    });
    if (!response.ok) return response.failure;

    const page = routePage(response.data, args.pagina, (customer) => ({
      id: customer.id,
      situacao: statusLabel(customer.status),
      cadastrado_em: customer.createdAt,
      third_party_content: { nome: customer.name, etiquetas: tagsOf(customer) },
    }));
    // Um aviso só para a lista inteira.
    return ok({ ...page, aviso: thirdParty(null).aviso });
  },
});

export const lerCliente = defineTool({
  name: "ler_cliente",
  set: "clientes",
  category: "read",
  permission: "customer:read",
  title: "Ler cliente",
  description:
    "Lê a ficha de um cliente: nome, situação, etiquetas, observações, campos adicionais preenchidos e documento mascarado. Não traz telefone nem e-mail, e não altera nada.",
  input: { id: idField("Id de buscar_clientes") },
  routes: {
    cliente: { method: "GET", path: "/api/customers/:id", params: { id: "uuid" } },
    campos: { method: "GET", path: "/api/custom-fields" },
  },
  async execute(ctx, args) {
    const response = await ctx.call("cliente", { params: { id: args.id } });
    if (!response.ok) return response.failure;
    const customer = customerIn(response.data);

    // Só os campos ativos, como a ficha na tela: valor de campo arquivado não sai.
    const values = (customer.customFields ?? {}) as CustomFieldValues;
    let filled: { campo_id: string; rotulo: string; valor: string }[] = [];
    if (Object.keys(values).length > 0) {
      const fields = await ctx.call("campos");
      if (!fields.ok) return fields.failure;
      filled = pickList(fields.data, "fields", ["id", "label", "type", "options"]).flatMap((field) => {
        const def = field as unknown as CustomFieldDef;
        const valor = displayCustomFieldValue(def, values[def.id]);
        return valor === null ? [] : [{ campo_id: def.id, rotulo: def.label, valor }];
      });
    }

    return ok({
      id: customer.id,
      situacao: statusLabel(customer.status),
      documento: maskDocument(customer.document),
      tem_email: Boolean(customer.email),
      telefone_confirmado: customer.phoneVerified,
      acesso_ao_portal: customer.hasPortalAccess,
      da_equipe: Boolean(customer.team),
      cadastrado_em: customer.createdAt,
      atualizado_em: customer.updatedAt,
      ...thirdParty({
        nome: customer.name,
        etiquetas: tagsOf(customer),
        observacoes: customer.notes ?? null,
        campos_adicionais: filled,
      }),
    });
  },
});

export const CLIENTES = [buscarClientes, lerCliente];
