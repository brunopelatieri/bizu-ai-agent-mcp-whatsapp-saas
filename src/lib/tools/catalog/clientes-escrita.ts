import { z } from "zod";
import { type CustomFieldDef, type CustomFieldValues, displayCustomFieldValue } from "@/lib/crm/values";
import {
  customFieldsInput,
  customFieldsPatch,
  FIELDS_ROUTE,
  fieldDefs,
  newCustomerLines,
  patchProblem,
  TAGS_ROUTE,
} from "@/lib/tools/catalog/campos";
import { customerIn, statusLabel, tagsOf } from "@/lib/tools/catalog/clientes";
import { defineTool } from "@/lib/tools/define-tool";
import { toolError } from "@/lib/tools/errors";
import { confirmationField, freeText, idField } from "@/lib/tools/fields";
import { fullText, ok, pickList, quoted, shownText, thirdParty } from "@/lib/tools/outcome";

/**
 * Escrita no cadastro de clientes. Não muda telefone (a troca envia link por WhatsApp), e-mail (desfaz o
 * acesso ao portal) nem situação (corta o acesso na hora): as três são da tela.
 */

const CUSTOMER = { method: "GET", path: "/api/customers/:id", params: { id: "uuid" } } as const;
const TAG_PARAMS = { id: "uuid", tagId: "uuid" } as const;
const NOTES_MAX = 2000;

/** O valor no resumo. */
const shown = (value: string | null | undefined) => (!value ? "vazio" : shownText(value));

/** O de antes pode sair cortado, porque está na tela; o novo sai inteiro. */
function change(label: string, before: string | null | undefined, after: string | null | undefined) {
  const next = after ? fullText(`${label}, texto novo`, after) : [];
  return after && shownText(after) !== quoted(after)
    ? [`${label}: de ${shown(before)} para um texto de ${after.length} caracteres`, ...next]
    : [`${label}: de ${shown(before)} para ${shown(after)}`];
}

/** O cliente que acabou de nascer. */
export const createdCustomer = (data: unknown) => {
  const customer = customerIn(data);
  return ok({
    id: customer.id,
    situacao: statusLabel(customer.status),
    ...thirdParty({ nome: customer.name, etiquetas: tagsOf(customer) }),
  });
};

export const criarCliente = defineTool({
  name: "criar_cliente",
  set: "clientes",
  category: "write",
  // Ler, porque o tipo de cada campo adicional vem de uma rota que pede `customer:read`.
  permission: ["customer:create", "customer:read"],
  title: "Criar cliente",
  description:
    "Cadastra um cliente na organização. Antes, confira com buscar_clientes se ele já existe: telefone repetido é recusado. Não envia convite nem mensagem.",
  input: {
    nome: freeText("Nome", 120),
    telefone: freeText("Telefone com DDD, ou com + e o código do país", 30),
    email: freeText("E-mail", 254).optional(),
    documento: freeText("CPF, CNPJ ou outro", 30).optional(),
    observacoes: freeText("Observações", NOTES_MAX).optional(),
    etiquetas: z
      .array(idField("Id de listar_etiquetas"))
      .max(20)
      .optional()
      .describe("Etiquetas do cliente (até 20)."),
    campos: customFieldsInput().optional(),
  },
  routes: { campos: FIELDS_ROUTE, criar: { method: "POST", path: "/api/customers" } },
  preview: {
    routes: { campos: FIELDS_ROUTE, etiquetas: TAGS_ROUTE },
    async describe(ctx, args) {
      const lines = await newCustomerLines(ctx, args);
      return Array.isArray(lines) ? { title: "Criar um cliente", lines } : lines;
    },
  },
  async execute(ctx, args) {
    let customFields: ReturnType<typeof customFieldsPatch> | undefined;
    if (args.campos) {
      const fields = await ctx.call("campos");
      if (!fields.ok) return fields.failure;
      customFields = customFieldsPatch(fieldDefs(fields.data), args.campos);
    }
    const response = await ctx.call("criar", {
      body: {
        name: args.nome,
        phone: args.telefone,
        email: args.email,
        document: args.documento,
        notes: args.observacoes,
        tagIds: args.etiquetas,
        customFields,
      },
    });
    return response.ok ? createdCustomer(response.data) : response.failure;
  },
});

/** Só o que muda, com o valor de antes ao lado. */
function fieldChanges(
  defs: readonly CustomFieldDef[],
  current: CustomFieldValues,
  patch: ReturnType<typeof customFieldsPatch>,
) {
  return defs
    .filter(({ id }) => Object.hasOwn(patch, id))
    .flatMap((def) =>
      change(
        `Campo ${quoted(def.label)}`,
        displayCustomFieldValue(def, current[def.id]),
        displayCustomFieldValue(def, patch[def.id]),
      ),
    );
}

export const atualizarCliente = defineTool({
  name: "atualizar_cliente",
  set: "clientes",
  category: "write",
  permission: ["customer:update", "customer:read"],
  confirmation: "token",
  title: "Atualizar cliente",
  description:
    "Muda nome, observações ou campos adicionais de um cliente. O que não for enviado fica como está. Telefone, e-mail e situação só mudam na tela. Pede confirmação: a primeira chamada só devolve o resumo.",
  input: {
    id: idField("Id de buscar_clientes"),
    nome: freeText("Nome novo", 120).optional(),
    observacoes: freeText("Texto novo, que substitui o atual", NOTES_MAX).optional(),
    campos: customFieldsInput().optional(),
    limpar: z.array(z.enum(["observacoes"])).max(1).optional().describe("O que apagar (até 1)."),
    limpar_campos: z
      .array(idField("Id de listar_campos_adicionais"))
      .max(30)
      .optional()
      .describe("Campos adicionais a esvaziar (até 30)."),
    confirmacao: confirmationField(),
  },
  routes: {
    cliente: CUSTOMER,
    campos: FIELDS_ROUTE,
    atualizar: { method: "PATCH", path: "/api/customers/:id", params: { id: "uuid" } },
  },
  async execute(ctx, args) {
    const clearsNotes = args.limpar?.includes("observacoes");
    const touchesFields = Boolean(args.campos?.length || args.limpar_campos?.length);
    if (args.nome === undefined && args.observacoes === undefined && !clearsNotes && !touchesFields) {
      return toolError("entrada_invalida", { motivo: "Nada para alterar." });
    }
    const both = args.campos?.some(({ campo_id }) => args.limpar_campos?.includes(campo_id));
    if ((clearsNotes && args.observacoes !== undefined) || both) {
      return toolError("entrada_invalida", { motivo: "O mesmo dado está para mudar e para apagar." });
    }

    const read = await ctx.call("cliente", { params: { id: args.id } });
    if (!read.ok) return read.failure;
    const customer = customerIn(read.data);
    const current = (customer.customFields ?? {}) as CustomFieldValues;

    let defs: CustomFieldDef[] = [];
    if (touchesFields) {
      const fields = await ctx.call("campos");
      if (!fields.ok) return fields.failure;
      defs = fieldDefs(fields.data);
    }
    const patch = customFieldsPatch(defs, args.campos, args.limpar_campos);
    const motivo = patchProblem(defs, patch);
    if (motivo) return toolError("entrada_invalida", { motivo });

    const notes = clearsNotes ? null : args.observacoes;
    const name = customer.name as string;
    const pending = await ctx.requireConfirmation(
      args,
      {
        title: `Atualizar o cliente ${quoted(name)}`,
        lines: [
          ...(args.nome === undefined ? [] : change("Nome", name, args.nome)),
          ...(notes === undefined ? [] : change("Observações", customer.notes as string | null, notes)),
          ...fieldChanges(defs, current, patch),
        ],
      },
      {
        state: {
          name,
          notes: customer.notes ?? null,
          fields: Object.keys(patch).map((id) => [id, current[id] ?? null]),
          updatedAt: customer.updatedAt,
        },
      },
    );
    if (pending) return pending;

    const response = await ctx.call("atualizar", {
      params: { id: args.id },
      body: { name: args.nome, notes, ...(touchesFields ? { customFields: patch } : {}) },
    });
    if (!response.ok) return response.failure;
    return ok({ id: args.id, atualizado: true });
  },
});

const tagInput = {
  cliente_id: idField("Id de buscar_clientes"),
  etiqueta_id: idField("Id de listar_etiquetas"),
};

export const aplicarEtiquetaNoCliente = defineTool({
  name: "aplicar_etiqueta_no_cliente",
  set: "clientes",
  category: "write",
  additive: true,
  permission: "customer:update",
  title: "Aplicar etiqueta no cliente",
  description: "Coloca uma etiqueta que já existe em um cliente. Se ele já a tem, nada muda.",
  input: tagInput,
  routes: {
    aplicar: { method: "PUT", path: "/api/customers/:id/tags/:tagId", params: TAG_PARAMS },
  },
  preview: {
    routes: { cliente: CUSTOMER, etiquetas: TAGS_ROUTE },
    async describe(ctx, args) {
      const read = await ctx.call("cliente", { params: { id: args.cliente_id } });
      if (!read.ok) return read.failure;
      const tags = await ctx.call("etiquetas");
      if (!tags.ok) return tags.failure;
      const tag = pickList(tags.data, "tags", ["id", "name"]).find(({ id }) => id === args.etiqueta_id);
      if (!tag) return toolError("nao_encontrado", { motivo: "Esta etiqueta não existe." });
      return {
        title: `Aplicar uma etiqueta no cliente ${quoted(customerIn(read.data).name)}`,
        lines: [`Etiqueta: ${quoted(tag.name)}`],
      };
    },
  },
  async execute(ctx, args) {
    const response = await ctx.call("aplicar", {
      params: { id: args.cliente_id, tagId: args.etiqueta_id },
    });
    if (!response.ok) return response.failure;
    return ok({ cliente_id: args.cliente_id, etiqueta_id: args.etiqueta_id, aplicada: true });
  },
});

export const removerEtiquetaDoCliente = defineTool({
  name: "remover_etiqueta_do_cliente",
  set: "clientes",
  category: "write",
  permission: ["customer:update", "customer:read"],
  confirmation: "token",
  title: "Remover etiqueta do cliente",
  description:
    "Tira uma etiqueta de um cliente. A etiqueta continua existindo. Pede confirmação: a primeira chamada só devolve o resumo.",
  input: { ...tagInput, confirmacao: confirmationField() },
  routes: {
    cliente: CUSTOMER,
    remover: { method: "DELETE", path: "/api/customers/:id/tags/:tagId", params: TAG_PARAMS },
  },
  async execute(ctx, args) {
    const read = await ctx.call("cliente", { params: { id: args.cliente_id } });
    if (!read.ok) return read.failure;
    const customer = customerIn(read.data);
    const tag = tagsOf(customer).find(({ id }) => id === args.etiqueta_id);
    if (!tag) return toolError("nao_encontrado", { motivo: "O cliente não tem esta etiqueta." });

    const pending = await ctx.requireConfirmation(
      args,
      {
        title: `Tirar uma etiqueta do cliente ${quoted(customer.name)}`,
        lines: [`Etiqueta: ${quoted(tag.nome)}`],
      },
      { state: { name: customer.name, tag: tag.nome } },
    );
    if (pending) return pending;

    const response = await ctx.call("remover", {
      params: { id: args.cliente_id, tagId: args.etiqueta_id },
    });
    if (!response.ok) return response.failure;
    return ok({ cliente_id: args.cliente_id, etiqueta_id: args.etiqueta_id, removida: true });
  },
});

export const CLIENTES_ESCRITA = [
  criarCliente,
  atualizarCliente,
  aplicarEtiquetaNoCliente,
  removerEtiquetaDoCliente,
];
