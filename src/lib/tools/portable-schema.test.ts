import { describe, expect, it } from "vitest";
import { z } from "zod";
import { TOOLS } from "@/lib/tools/catalog";
import {
  confirmationField,
  dateField,
  dateTimeField,
  freeText,
  idField,
  limitField,
  pageField,
} from "@/lib/tools/fields";
import { assertPortable, toPortableSchema, toStrictJsonSchema } from "@/lib/tools/portable-schema";

/** O contrato que vale nos aplicativos MCP e nos provedores de modelo (`docs/specs/mcp/spec-ferramentas.md`). */

const check = (input: Record<string, z.ZodType>) => () => assertPortable(z.strictObject(input));
const d = <T extends z.ZodType>(schema: T) => schema.describe("um campo de teste");

describe("assertPortable", () => {
  it("aceita os campos prontos e o que eles compõem", () => {
    expect(
      check({
        id: idField("Id do cliente"),
        texto: freeText("Nome", 80),
        pagina: pageField(),
        limite: limitField(50),
        dia: dateField("Dia"),
        momento: dateTimeField("Momento").optional(),
        confirmacao: confirmationField(),
      }),
    ).not.toThrow();
    expect(
      check({
        situacao: z.enum(["aberto", "pago"]).optional().describe("Filtra pela situação."),
        ligado: d(z.boolean()),
        campos: z
          .array(z.strictObject({ campo_id: idField("Id do campo"), valor: freeText("Valor", 200) }))
          .max(10)
          .describe("Até 10 campos."),
      }),
    ).not.toThrow();
    expect(check({})).not.toThrow();
  });

  it.each<[string, Record<string, z.ZodType>]>([
    ["nullable", { a: d(z.string().max(5).nullable()) }],
    ["default", { a: d(z.number().default(1)) }],
    ["união", { a: d(z.union([z.string(), z.number()])) }],
    [
      "união discriminada",
      {
        a: d(
          z.discriminatedUnion("t", [
            z.strictObject({ t: z.literal("x") }),
            z.strictObject({ t: z.literal("y") }),
          ]),
        ),
      },
    ],
    ["interseção", { a: d(z.intersection(z.strictObject({}), z.strictObject({}))) }],
    ["record", { a: d(z.record(z.string(), z.string())) }],
    ["map", { a: d(z.map(z.string(), z.string())) }],
    ["set", { a: d(z.set(z.string())) }],
    ["tupla", { a: d(z.tuple([z.string()])) }],
    ["lazy", { a: d(z.lazy(() => z.string())) }],
    ["date", { a: d(z.date()) }],
    ["bigint", { a: d(z.bigint()) }],
    ["transform", { a: d(z.string().transform((value) => value.length)) }],
    ["trim", { a: d(z.string().trim()) }],
    ["refine", { a: d(z.string().refine((value) => value !== "x")) }],
    ["superRefine", { a: d(z.array(d(z.string())).superRefine(() => {})) }],
    ["coerce", { a: d(z.coerce.number()) }],
    ["custom", { a: d(z.custom<string>(() => true)) }],
    ["any", { a: d(z.any()) }],
    ["unknown", { a: d(z.unknown()) }],
    ["uuid", { a: d(z.uuid()) }],
    ["email", { a: d(z.email()) }],
    ["regex", { a: d(z.string().regex(/a/)) }],
    ["objeto aberto", { a: d(z.object({ b: d(z.string()) })) }],
    ["objeto aninhado com campo sem descrição", { a: d(z.strictObject({ b: z.string() })) }],
    ["campo sem descrição", { a: z.string() }],
    ["chave extra em meta", { a: z.string().meta({ description: "um campo", examples: ["b"] }) }],
    ["enum numérico", { a: d(z.enum({ Um: 1, Dois: 2 })) }],
    ["enum que só difere por maiúscula", { a: d(z.enum(["Aberto", "aberto"])) }],
    ["enum com mais de 50 valores", { a: d(z.enum(Array.from({ length: 51 }, (_, i) => `v${i}`))) }],
    ["número fracionário sem limite dito", { a: d(z.number().max(50)) }],
    ["texto com limite não dito", { a: d(z.string().max(50)) }],
    ["lista com limite não dito", { a: d(z.array(d(z.string())).max(3)) }],
  ])("recusa %s", (_name, input) => {
    expect(check(input)).toThrow();
  });

  it("recusa a raiz aberta", () => {
    expect(() => assertPortable(z.object({ a: d(z.string()) }))).toThrow(/strictObject/);
  });

  it("recusa mais de 16 campos, mais de 8 opcionais e mais de 4 níveis", () => {
    const many = (total: number, optional: boolean) =>
      Object.fromEntries(
        Array.from({ length: total }, (_, i) => [
          `c${i}`,
          optional ? z.boolean().optional().describe("campo") : z.boolean().describe("campo"),
        ]),
      );
    expect(check(many(16, false))).not.toThrow();
    expect(check(many(17, false))).toThrow(/16 campos/);
    expect(check(many(8, true))).not.toThrow();
    expect(check(many(9, true))).toThrow(/8 opcionais/);

    const nest = (levels: number): z.ZodType =>
      levels === 0 ? d(z.boolean()) : d(z.strictObject({ n: nest(levels - 1) }));
    expect(check({ a: nest(3) })).not.toThrow();
    expect(check({ a: nest(4) })).toThrow(/níveis/);
  });
});

describe("toPortableSchema", () => {
  it("objeto fechado, sem $schema, sem pattern e sem os limites do inteiro seguro", () => {
    const schema = toPortableSchema(
      z.strictObject({
        id: idField("Id"),
        dia: dateField("Dia").optional(),
        pagina: pageField(),
        numero: z.int().describe("Número"),
      }),
    );
    expect(schema).toEqual({
      type: "object",
      properties: {
        id: { type: "string", minLength: 36, maxLength: 36, description: "Id" },
        dia: { type: "string", format: "date", description: "Dia" },
        pagina: {
          type: "integer",
          minimum: 1,
          maximum: 1000,
          description: expect.stringContaining("1000"),
        },
        numero: { type: "integer", description: "Número" },
      },
      required: ["id", "numero"],
      additionalProperties: false,
    });
  });

  it("sem parâmetros é um objeto vazio e fechado", () => {
    expect(toPortableSchema(z.strictObject({}))).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
  });
});

describe("toStrictJsonSchema", () => {
  it("tudo em required, opcional vira nulo, sem limites, também aninhado", () => {
    const jsonSchema = toPortableSchema(
      z.strictObject({
        id: idField("Id"),
        situacao: z.enum(["a", "b"]).optional().describe("Situação"),
        itens: z
          .array(z.strictObject({ valor: freeText("Valor", 20).optional() }))
          .max(5)
          .optional()
          .describe("Até 5 itens"),
      }),
    );
    expect(toStrictJsonSchema({ jsonSchema })).toEqual({
      type: "object",
      properties: {
        id: { type: "string", description: "Id" },
        situacao: { type: ["string", "null"], enum: ["a", "b", null], description: "Situação" },
        itens: {
          type: ["array", "null"],
          description: "Até 5 itens",
          items: {
            type: "object",
            properties: {
              valor: { type: ["string", "null"], description: expect.stringContaining("20") },
            },
            required: ["valor"],
            additionalProperties: false,
          },
        },
      },
      required: ["id", "situacao", "itens"],
      additionalProperties: false,
    });
  });

  it("vale para todo o catálogo", () => {
    const banned = /"(minimum|maximum|minLength|maxLength|minItems|maxItems|pattern|oneOf|allOf|\$ref|\$schema)":/;
    for (const tool of TOOLS) {
      const strict = toStrictJsonSchema(tool);
      expect(JSON.stringify(strict), tool.name).not.toMatch(banned);
      expect(strict.required, tool.name).toEqual(Object.keys(strict.properties as object));
      expect(strict.additionalProperties, tool.name).toBe(false);
    }
  });
});
