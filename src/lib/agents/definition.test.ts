import { describe, expect, it } from "vitest";
import {
  agentDefinitionSchema,
  canonicalJson,
  changedFields,
  definitionHash,
  emptyDefinition,
} from "@/lib/agents/definition";
import { allowedHostSchema, normalizeContact } from "@/lib/schemas/agent";

const valid = { ...emptyDefinition(), instructions: "Resuma o pedido." };
const parse = (patch: object) => agentDefinitionSchema.safeParse({ ...valid, ...patch }).success;

describe("definição", () => {
  it("o ponto de partida é válido, sem ferramenta, sub-agente nem base", () => {
    const empty = emptyDefinition();

    expect(agentDefinitionSchema.parse(empty)).toEqual(empty);
    expect(empty).toMatchObject({ toolSets: [], tools: [], subagents: [], audience: "internal" });
  });

  it("recusa campo desconhecido: a definição é fechada", () => {
    expect(parse({ autonomousTools: ["x"] })).toBe(false);
    expect(parse({ params: { topP: 1 } })).toBe(false);
  });

  it.each([
    ["instruções grandes demais", { instructions: "a".repeat(16_001) }],
    ["modelo sem provedor", { model: "gpt" }],
    ["temperatura fora de 0 a 1", { params: { temperature: 2 } }],
    ["ferramenta com nome inválido", { tools: ["Apagar Tudo"] }],
    ["item repetido", { toolSets: ["basico", "basico"] }],
    ["base que não é um id", { knowledgeBaseIds: ["minha"] }],
    ["passos zerados", { limits: { maxSteps: 0, budgetMicroUsd: null, timeoutS: null } }],
    ["superfície desconhecida", { surfaces: ["whatsapp"] }],
  ])("recusa %s", (_label, patch) => {
    expect(parse(patch)).toBe(false);
  });

  it("limita os sub-agentes a 8 e não aceita apelido repetido", () => {
    const sub = (alias: string) => ({
      agentId: crypto.randomUUID(),
      alias,
      description: "quando pedirem",
    });

    expect(parse({ subagents: [sub("cobranca"), sub("suporte")] })).toBe(true);
    expect(parse({ subagents: [sub("cobranca"), sub("cobranca")] })).toBe(false);
    expect(parse({ subagents: [sub("Com Espaço")] })).toBe(false);
    expect(parse({ subagents: Array.from({ length: 9 }, (_, i) => sub(`a${i}`)) })).toBe(false);
  });

  it.each([
    ["exemplo.com.br", true],
    ["Loja.Exemplo.COM", true],
    ["xn--caf-dma.com", true],
    ["https://exemplo.com", false],
    ["exemplo.com/pagina", false],
    ["exemplo.com:8080", false],
    ["usuario@exemplo.com", false],
    ["192.168.0.1", false],
    ["localhost", false],
    ["ехample.com", false], // letra cirílica
  ])("host %j: %s", (host, ok) => {
    expect(allowedHostSchema.safeParse(host).success).toBe(ok);
  });

  it.each([
    ["(11) 98888-7777", "11988887777"],
    ["+55 11 98888-7777", "5511988887777"],
    ["529.982.247-25", "52998224725"],
    ["11.222.333/0001-81", "11222333000181"],
    ["Loja@Exemplo.com", "loja@exemplo.com"],
    ["3F2504E0-4F89-41D3-9A0C-0305E82C3301", "3f2504e0-4f89-41d3-9a0c-0305e82c3301"],
    ["123", null],
    ["pagamento@", null],
    ["https://exemplo.com", null],
  ])("contato %j vira %j", (value, expected) => {
    expect(normalizeContact(value)).toBe(expected);
  });
});

describe("retrato", () => {
  it("não depende da ordem das chaves e ignora campo ausente", () => {
    expect(canonicalJson({ b: 1, a: [2, { d: 3, c: undefined }] })).toBe(
      canonicalJson({ a: [2, { d: 3 }], b: 1 }),
    );
    expect(definitionHash(valid)).toBe(definitionHash({ ...valid }));
    expect(definitionHash(valid)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("muda com qualquer campo, e a ordem de uma lista conta", () => {
    expect(definitionHash({ ...valid, instructions: "Outra." })).not.toBe(definitionHash(valid));
    expect(definitionHash({ ...valid, tools: ["ler_a", "ler_b"] })).not.toBe(
      definitionHash({ ...valid, tools: ["ler_b", "ler_a"] }),
    );
  });

  it("lista os campos que mudaram", () => {
    expect(changedFields(null, valid)).toEqual(["instructions"]);
    expect(changedFields(valid, { ...valid, model: "a:b", surfaces: [] })).toEqual([
      "model",
      "surfaces",
    ]);
    expect(changedFields(valid, valid)).toEqual([]);
  });
});
