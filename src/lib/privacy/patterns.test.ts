import { describe, expect, it } from "vitest";
import {
  findCredentials,
  findPersonalData,
  HIDDEN,
  maskSensitive,
  PATTERN_INPUT_LIMIT,
} from "@/lib/privacy/patterns";

// Segredos de mentira montados em pedaços: o arquivo não carrega nada com cara de chave.
const fake = (prefix: string, size = 32) => `${prefix}${"a1B2".repeat(20).slice(0, size)}`;
const jwt = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjMifQ", "c2lnbmF0dXJh"].join(".");
const pem = (kind: string) => `-----BEGIN ${kind}PRIVATE KEY-----\nabc\n-----END ${kind}PRIVATE KEY-----`;

const kinds = (text: string) => findCredentials(text).map(({ kind }) => kind);
const personal = (text: string) => findPersonalData(text).map(({ kind }) => kind);

describe("findCredentials", () => {
  it.each([
    ["chave privada", pem(""), "private_key"],
    ["chave privada RSA", pem("RSA "), "private_key"],
    ["só o cabeçalho", "-----BEGIN OPENSSH PRIVATE KEY-----", "private_key"],
    ["JWT", `token: ${jwt}`, "jwt"],
    ["Bearer", `Authorization: Bearer ${fake("", 24)}`, "bearer"],
    ["OpenAI", `use ${fake("sk-proj-")}`, "api_key"],
    ["Anthropic", fake("sk-ant-api03-"), "api_key"],
    ["OpenRouter", fake("sk-or-v1-"), "api_key"],
    ["Stripe", fake("sk_live_"), "api_key"],
    ["webhook", fake("whsec_"), "api_key"],
    ["AWS", "AKIAIOSFODNN7EXAMPLE", "api_key"],
    ["Google", fake("AIza", 35), "api_key"],
    ["GitHub", fake("ghp_", 36), "api_key"],
    ["Resend", fake("re_"), "api_key"],
    ["senha no endereço", "postgres://usuario:segredo@db.exemplo.com/app", "url_password"],
  ])("acha %s", (_label, text, kind) => {
    expect(kinds(text)).toContain(kind);
  });

  it.each([
    "Responda com educação e cite o número do pedido.",
    "Use Bearer authentication quando precisar.",
    "O campo é task-list-of-the-week-2024.",
    "risk-assessment-and-mitigation-plan",
    "re_enviar_mensagem_de_boas_vindas_agora",
    "Acesse https://exemplo.com/ajuda:faq para saber mais.",
    "Fale com contato@exemplo.com",
    "-----BEGIN CERTIFICATE-----",
    "-----BEGIN PUBLIC KEY-----",
  ])("não acha nada em %j", (text) => {
    expect(findCredentials(text)).toEqual([]);
  });

  it("texto acima do teto é achado, não ignorado", () => {
    expect(kinds("a".repeat(PATTERN_INPUT_LIMIT + 1))).toEqual(["too_long"]);
  });

  it("não trava em texto hostil", () => {
    const hostile = [
      `-----BEGIN PRIVATE KEY-----`.repeat(2_000),
      "eyJ".repeat(20_000),
      "a:".repeat(30_000),
      "https://".repeat(5_000),
    ];
    const start = performance.now();

    for (const text of hostile) {
      findCredentials(text);
      findPersonalData(text);
    }

    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

describe("findPersonalData", () => {
  it.each([
    ["CPF com pontuação", "CPF 529.982.247-25", ["cpf"]],
    ["CPF sem pontuação", "52998224725", ["cpf"]],
    ["CNPJ com pontuação", "11.222.333/0001-81", ["cnpj"]],
    ["CNPJ alfanumérico", "12.ABC.345/01DE-35", ["cnpj"]],
    ["cartão", "4111 1111 1111 1111", ["card"]],
    ["e-mail", "fale com maria.silva+x@exemplo.com.br", ["email"]],
    ["telefone", "ligue (11) 98888-7777", ["phone"]],
    ["telefone com país", "+55 11 98888-7777", ["phone"]],
  ])("acha %s", (_label, text, expected) => {
    expect(personal(text)).toEqual(expected);
  });

  it.each([
    "Pedido 12345 de 3 itens",
    "R$ 1.234,56 em 10/12/2026",
    "CEP 01310-100",
    "versão 2.0.1",
  ])("não acha nada em %j", (text) => {
    expect(findPersonalData(text)).toEqual([]);
  });

  it("não trata CPF, CNPJ ou cartão com dígito errado como tal", () => {
    expect(personal("529.982.247-26")).not.toContain("cpf");
    expect(personal("11.222.333/0001-82")).not.toContain("cnpj");
    expect(personal("4111 1111 1111 1112")).not.toContain("card");
  });
});

describe("maskSensitive", () => {
  it("oculta credencial, CPF, CNPJ e cartão, e mantém o resto", () => {
    const masked = maskSensitive(
      `chave ${fake("sk-")} do CPF 529.982.247-25, CNPJ 11.222.333/0001-81 e cartão 4111111111111111.`,
    );

    expect(masked).toBe(
      `chave ${HIDDEN} do CPF ${HIDDEN}, CNPJ ${HIDDEN} e cartão ${HIDDEN}.`,
    );
  });

  it("mantém e-mail e telefone", () => {
    const text = "fale com a@b.com ou (11) 98888-7777";

    expect(maskSensitive(text)).toBe(text);
  });

  it("descarta o que passa do teto", () => {
    const masked = maskSensitive(`${"a".repeat(PATTERN_INPUT_LIMIT)}529.982.247-25`);

    expect(masked.endsWith(HIDDEN)).toBe(true);
    expect(masked).not.toContain("529");
  });
});
