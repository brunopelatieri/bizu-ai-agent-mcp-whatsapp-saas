import { z } from "zod";
import type { JsonSchema } from "@/lib/tools/types";

/**
 * O contrato portátil: o `input` de toda ferramenta vira um JSON Schema que vale nos aplicativos MCP e
 * nos provedores de modelo. As doze regras, com o motivo de cada uma, estão em
 * `docs/specs/mcp/spec-ferramentas.md` ("Contrato portátil"). Tipo que não está aqui é recusado.
 */

const MAX_LEVELS = 4;
const MAX_FIELDS = 16;
const MAX_OPTIONAL = 8;
const MAX_ENUM = 50;

type Def = {
  type: string;
  coerce?: boolean;
  format?: string;
  checks?: { _zod: { def: Record<string, unknown> } }[];
  catchall?: z.ZodType;
  entries?: Record<string, unknown>;
  innerType?: z.ZodType;
  element?: z.ZodType;
};

const defOf = (schema: z.ZodType) => schema._zod.def as unknown as Def;

const ALLOWED_CHECKS: Record<string, readonly string[]> = {
  string: ["length_equals", "min_length", "max_length"],
  number: ["number_format", "greater_than", "less_than"],
  array: ["min_length", "max_length"],
};

type Count = { fields: number; optional: number };

const limitsOf = (def: Def) =>
  (def.checks ?? []).flatMap(({ _zod: { def: check } }) => {
    if (check.check === "max_length") return [Number(check.maximum)];
    // `min(0)` e `min(1)` são o esperado; os demais mínimos o modelo precisa ler.
    if (check.check === "less_than") return [Number(check.value)];
    if (check.check === "greater_than" && Number(check.value) > 1) return [Number(check.value)];
    return [];
  });

function assertChecks(def: Def, where: string) {
  const allowed = ALLOWED_CHECKS[def.type] ?? [];
  for (const { _zod } of def.checks ?? []) {
    const { check, format } = _zod.def;
    if (!allowed.includes(String(check)) || (check === "number_format" && format !== "safeint")) {
      throw new Error(`${where}: "${String(format ?? check)}" não é portátil`);
    }
  }
}

function assertField(outer: z.ZodType, where: string, level: number, count: Count, named: boolean) {
  const optional = defOf(outer).type === "optional";
  const schema = optional ? (defOf(outer).innerType as z.ZodType) : outer;
  if (named) {
    count.fields += 1;
    if (optional) count.optional += 1;
  }

  const meta = { ...z.globalRegistry.get(schema), ...z.globalRegistry.get(outer) };
  const extra = Object.keys(meta).find((key) => key !== "description");
  if (extra) throw new Error(`${where}: "${extra}" em meta() não é portátil`);
  const description = String(meta.description ?? "").trim();
  if (named && !description) throw new Error(`${where}: falta a descrição`);

  const def = defOf(schema);
  if (def.coerce) throw new Error(`${where}: coerce não é portátil`);
  assertChecks(def, where);
  for (const limit of named ? limitsOf(def) : []) {
    if (!description.includes(String(limit))) {
      throw new Error(`${where}: o limite ${limit} precisa aparecer também na descrição`);
    }
  }

  switch (def.type) {
    case "boolean":
      return;
    case "string":
      if (def.format && def.format !== "date" && def.format !== "datetime") {
        throw new Error(`${where}: formato "${def.format}" não é portátil`);
      }
      return;
    case "number":
      if (def.format && def.format !== "safeint") {
        throw new Error(`${where}: formato "${def.format}" não é portátil`);
      }
      return;
    case "enum": {
      const values = Object.values(def.entries ?? {});
      if (!values.every((value) => typeof value === "string")) {
        throw new Error(`${where}: enum só de textos`);
      }
      if (values.length > MAX_ENUM) throw new Error(`${where}: enum com mais de ${MAX_ENUM} valores`);
      if (new Set(values.map((value) => String(value).toLowerCase())).size !== values.length) {
        throw new Error(`${where}: dois valores do enum só diferem por maiúscula`);
      }
      return;
    }
    case "array":
      assertLevel(level + 1, where);
      assertField(def.element as z.ZodType, `${where}[]`, level + 1, count, false);
      return;
    case "object":
      assertObject(schema, where, level + 1, count);
      return;
    default:
      throw new Error(`${where}: "${def.type}" não é portátil`);
  }
}

function assertLevel(level: number, where: string) {
  if (level > MAX_LEVELS) throw new Error(`${where}: mais de ${MAX_LEVELS} níveis`);
}

function assertObject(schema: z.ZodType, where: string, level: number, count: Count) {
  assertLevel(level, where);
  const { catchall, checks } = defOf(schema);
  if (!catchall || defOf(catchall).type !== "never") {
    throw new Error(`${where}: use z.strictObject`);
  }
  if (checks?.length) throw new Error(`${where}: refine não é portátil`);
  for (const [name, field] of Object.entries((schema as z.ZodObject<Record<string, z.ZodType>>).shape)) {
    assertField(field, where === "entrada" ? name : `${where}.${name}`, level, count, true);
  }
}

/** Aplica as regras de autoria. Lança com o campo e o motivo. */
export function assertPortable(schema: z.ZodType) {
  if (defOf(schema).type !== "object") throw new Error("entrada: use z.strictObject");
  const count: Count = { fields: 0, optional: 0 };
  assertObject(schema, "entrada", 1, count);
  if (count.fields > MAX_FIELDS) throw new Error(`entrada: mais de ${MAX_FIELDS} campos`);
  if (count.optional > MAX_OPTIONAL) throw new Error(`entrada: mais de ${MAX_OPTIONAL} opcionais`);
}

const isObject = (value: unknown): value is JsonSchema =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Aplica `change` a um schema e aos que ele contém, de dentro para fora. */
function mapSchema(schema: JsonSchema, change: (schema: JsonSchema) => JsonSchema): JsonSchema {
  const next = { ...schema };
  if (isObject(next.properties)) {
    next.properties = Object.fromEntries(
      Object.entries(next.properties).map(([name, field]) => [
        name,
        mapSchema(field as JsonSchema, change),
      ]),
    );
  }
  if (isObject(next.items)) next.items = mapSchema(next.items, change);
  return change(next);
}

/** O `inputSchema` do MCP: JSON Schema 2020-12, sem `$schema` e sem o que o Zod junta por conta própria. */
export function toPortableSchema(schema: z.ZodObject): JsonSchema {
  const { $schema: _dialect, ...json } = z.toJSONSchema(schema, {
    target: "draft-2020-12",
    io: "input",
    unrepresentable: "throw",
    cycles: "throw",
    reused: "inline",
  }) as JsonSchema;

  return mapSchema(json, ({ pattern, ...field }) => {
    if (pattern !== undefined && field.format === undefined) field.pattern = pattern;
    if (field.minimum === Number.MIN_SAFE_INTEGER) delete field.minimum;
    if (field.maximum === Number.MAX_SAFE_INTEGER) delete field.maximum;
    return field;
  });
}

const UNSUPPORTED_IN_STRICT = ["minimum", "maximum", "maxItems", "minItems", "minLength", "maxLength"];

/**
 * Para provedor em modo estrito: todo campo em `required`, o opcional aceita `null` (que `runTool` lê
 * como ausente), e nenhum limite. Quem usa e quando é decisão do adaptador.
 */
export function toStrictJsonSchema(tool: { jsonSchema: JsonSchema }): JsonSchema {
  return mapSchema(tool.jsonSchema, (schema) => {
    const next = Object.fromEntries(
      Object.entries(schema).filter(([key]) => !UNSUPPORTED_IN_STRICT.includes(key)),
    );
    if (!isObject(next.properties)) return next;

    const required = (next.required ?? []) as string[];
    next.properties = Object.fromEntries(
      Object.entries(next.properties).map(([name, field]) => {
        const property = field as JsonSchema;
        if (required.includes(name)) return [name, property];
        return [
          name,
          {
            ...property,
            type: [property.type, "null"],
            ...(Array.isArray(property.enum) ? { enum: [...property.enum, null] } : {}),
          },
        ];
      }),
    );
    next.required = Object.keys(next.properties as object);
    return next;
  });
}
