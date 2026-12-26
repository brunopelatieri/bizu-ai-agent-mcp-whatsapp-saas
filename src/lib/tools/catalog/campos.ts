import { z } from "zod";
import { buildCustomFieldsSchema, type CustomFieldDef, type CustomFieldsPatch } from "@/lib/crm/values";
import { idField } from "@/lib/tools/fields";
import { pickList, quoted } from "@/lib/tools/outcome";

/** Os campos adicionais do cadastro na escrita: o modelo manda texto, e o tipo é o da definição. */

export const FIELDS_ROUTE = { method: "GET", path: "/api/custom-fields" } as const;

export const customFieldsInput = () =>
  z
    .array(
      z.strictObject({
        campo_id: idField("Id de listar_campos_adicionais"),
        valor: z
          .string()
          .min(1)
          .max(2000)
          .describe(
            "Em texto: data AAAA-MM-DD, sim ou não, número, ou o valor da opção (várias, separadas por vírgula). Até 2000 caracteres.",
          ),
      }),
    )
    .min(1)
    .max(30)
    .describe("Campos adicionais a preencher (até 30).");

type Filled = { campo_id: string; valor: string };

const YES_NO = new Map([["sim", true], ["true", true], ["não", false], ["nao", false], ["false", false]]);

/** Sem conversão possível, o texto segue como veio: é a rota que recusa, com o motivo. */
function typed({ type }: CustomFieldDef, text: string) {
  const value = text.trim();
  switch (type) {
    case "number":
      return /^-?\d+([.,]\d+)?$/.test(value) ? Number(value.replace(",", ".")) : value;
    case "boolean":
      return YES_NO.get(value.toLowerCase()) ?? value;
    case "multiselect":
      return value.split(",").map((item) => item.trim()).filter(Boolean);
    default:
      return value;
  }
}

export const fieldDefs = (data: unknown) =>
  pickList(data, "fields", ["id", "key", "label", "type", "options", "required"]) as unknown as CustomFieldDef[];

/** O `customFields` da rota. Id desconhecido vai como veio, e a rota o recusa. */
export const customFieldsPatch = (
  defs: readonly CustomFieldDef[],
  filled: readonly Filled[] = [],
  cleared: readonly string[] = [],
): CustomFieldsPatch => ({
  ...Object.fromEntries(cleared.map((id) => [id, null])),
  ...Object.fromEntries(
    filled.map(({ campo_id: id, valor }) => {
      const def = defs.find((item) => item.id === id);
      return [id, def ? typed(def, valor) : valor];
    }),
  ),
});

/** A regra da rota, antes de pedir a confirmação: ninguém confirma um valor que será recusado. */
export function patchProblem(defs: readonly CustomFieldDef[], patch: CustomFieldsPatch) {
  if (Object.keys(patch).some((id) => !defs.some((def) => def.id === id))) {
    return "Campo adicional desconhecido ou arquivado.";
  }
  const parsed = buildCustomFieldsSchema([...defs], { requireAll: false }).safeParse(patch);
  if (parsed.success) return null;
  const [issue] = parsed.error.issues;
  const label = defs.find(({ id }) => id === issue?.path[0])?.label;
  return `Campo ${quoted(label)}: ${issue?.message ?? "valor inválido."}`;
}
