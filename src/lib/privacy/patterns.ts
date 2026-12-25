import { isValidCpf } from "@/lib/schemas/billing";

/**
 * Padrões de texto sensível em texto livre (`docs/specs/agentes/spec-agente.md`). Arquivo do
 * núcleo, sem dependência de módulo. É detecção por padrão, **não** garantia: a tela nunca diz
 * "sem dado pessoal", só "nenhum sinal encontrado".
 *
 * As expressões têm quantificador limitado, e a entrada tem teto, para não travar em texto hostil.
 */

/** Acima disto o texto não é analisado inteiro, e as funções falham para o lado seguro. */
export const PATTERN_INPUT_LIMIT = 100_000;

export const HIDDEN = "[oculto]";

export type CredentialKind =
  | "private_key"
  | "jwt"
  | "bearer"
  | "api_key"
  | "url_password"
  | "too_long";

export type PersonalDataKind = "cpf" | "cnpj" | "card" | "email" | "phone";

export type Found<K> = { kind: K; start: number; end: number };

/** Prefixos conhecidos de chave de API. Lista fechada: provedor novo entra aqui, com teste. */
const API_KEYS = [
  String.raw`sk-[A-Za-z0-9_-]{16,200}`, // OpenAI, Anthropic (sk-ant-), OpenRouter (sk-or-)
  String.raw`(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{10,200}`, // Stripe
  String.raw`whsec_[A-Za-z0-9+/=]{16,200}`, // segredo de webhook
  String.raw`xai-[A-Za-z0-9]{20,200}`,
  String.raw`AIza[0-9A-Za-z_-]{35}`, // Google
  String.raw`AKIA[0-9A-Z]{16}`, // AWS
  String.raw`gh[pousr]_[A-Za-z0-9]{30,200}`,
  String.raw`github_pat_[A-Za-z0-9_]{40,200}`,
  String.raw`glpat-[A-Za-z0-9_-]{20,100}`,
  String.raw`xox[abprs]-[A-Za-z0-9-]{10,200}`, // Slack
  String.raw`SG\.[A-Za-z0-9_-]{20,100}\.[A-Za-z0-9_-]{20,100}`, // SendGrid
  String.raw`re_(?=[A-Za-z0-9_]{0,40}[0-9])[A-Za-z0-9_]{24,100}`, // Resend
  String.raw`EAA[A-Za-z0-9]{40,400}`, // Meta
  String.raw`npm_[A-Za-z0-9]{36}`,
  String.raw`AGE-SECRET-KEY-1[0-9A-Z]{40,80}`,
].join("|");

const CREDENTIALS: readonly { kind: CredentialKind; pattern: RegExp }[] = [
  // O cabeçalho basta; o corpo, quando presente, sai junto.
  {
    kind: "private_key",
    pattern:
      /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY-----(?:[\s\S]{0,8000}?-----END [A-Z0-9 ]{0,40}PRIVATE KEY-----)?/g,
  },
  { kind: "jwt", pattern: /eyJ[\w-]{4,4000}\.eyJ[\w-]{4,8000}\.[\w-]{4,2000}/g },
  { kind: "bearer", pattern: /\bbearer[ \t]{1,5}(?=[\w.~+/-]{0,40}\d)[\w.~+/-]{16,2000}={0,2}/gi },
  { kind: "api_key", pattern: new RegExp(`(?<![A-Za-z0-9_-])(?:${API_KEYS})`, "g") },
  {
    kind: "url_password",
    pattern: /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/?#@:"']{1,100}:[^\s/?#@"']{1,200}@[^\s"']{1,200}/gi,
  },
];

function matches<K>(text: string, kind: K, pattern: RegExp): Found<K>[] {
  return Array.from(text.matchAll(pattern), (match) => ({
    kind,
    start: match.index,
    end: match.index + match[0].length,
  }));
}

export function findCredentials(text: string): Found<CredentialKind>[] {
  if (text.length > PATTERN_INPUT_LIMIT) {
    return [{ kind: "too_long", start: PATTERN_INPUT_LIMIT, end: text.length }];
  }

  return CREDENTIALS.flatMap(({ kind, pattern }) => matches(text, kind, pattern));
}

/** Dígito verificador do CNPJ, também o alfanumérico: o valor de cada caractere é o código menos 48. */
function isCnpj(value: string) {
  const chars = value.replace(/[./-]/g, "");
  if (chars.length !== 14 || /^(.)\1+$/.test(chars)) return false;

  const digit = (length: number) => {
    let sum = 0;
    let weight = 2;

    for (let index = length - 1; index >= 0; index -= 1) {
      sum += (chars.charCodeAt(index) - 48) * weight;
      weight = weight === 9 ? 2 : weight + 1;
    }

    const rest = sum % 11;
    return rest < 2 ? 0 : 11 - rest;
  };

  return chars.endsWith(`${digit(12)}${digit(13)}`);
}

/** Algoritmo de Luhn, para número de cartão. */
function isCard(value: string) {
  const digits = value.replace(/[ -]/g, "");
  if (digits.length < 13 || digits.length > 19 || /^(\d)\1+$/.test(digits)) return false;

  let sum = 0;

  for (let index = 0; index < digits.length; index += 1) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) digit = digit > 4 ? digit * 2 - 9 : digit * 2;
    sum += digit;
  }

  return sum % 10 === 0;
}

type Personal = { kind: PersonalDataKind; pattern: RegExp; valid?: (value: string) => boolean };

/** Na ordem em que ganham o trecho: um CPF válido não é contado de novo como telefone. */
const PERSONAL: readonly Personal[] = [
  {
    kind: "cnpj",
    pattern:
      /(?<![A-Z0-9])[A-Z0-9]{2}\.?[A-Z0-9]{3}\.?[A-Z0-9]{3}\/?[A-Z0-9]{4}-?\d{2}(?![A-Z0-9])/g,
    valid: isCnpj,
  },
  { kind: "cpf", pattern: /(?<!\d)\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?!\d)/g, valid: isValidCpf },
  { kind: "card", pattern: /(?<!\d)\d(?:[ -]?\d){12,18}(?!\d)/g, valid: isCard },
  {
    kind: "email",
    pattern: /[\w.+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,8}/gi,
  },
  {
    kind: "phone",
    pattern:
      /(?<![\d.])(?:\+?55[ .-]?)?(?:\(\d{2}\)|\d{2})[ .-]?9?\d{4}[ .-]?\d{4}(?![\d.])/g,
  },
];

const overlaps = (a: { start: number; end: number }, b: { start: number; end: number }) =>
  a.start < b.end && b.start < a.end;

export function findPersonalData(text: string): Found<PersonalDataKind>[] {
  const scanned = text.slice(0, PATTERN_INPUT_LIMIT);
  const found: Found<PersonalDataKind>[] = [];

  for (const { kind, pattern, valid } of PERSONAL) {
    for (const match of matches(scanned, kind, pattern)) {
      if (valid && !valid(scanned.slice(match.start, match.end))) continue;
      if (found.some((other) => overlaps(other, match))) continue;

      found.push(match);
    }
  }

  return found.sort((a, b) => a.start - b.start);
}

/** Troca por `[oculto]` credenciais, CPF, CNPJ e cartão. O que passa do teto é descartado. */
export function maskSensitive(text: string): string {
  const scanned = text.slice(0, PATTERN_INPUT_LIMIT);
  const ranges = [
    ...findCredentials(scanned),
    ...findPersonalData(scanned).filter(({ kind }) => kind !== "email" && kind !== "phone"),
  ].sort((a, b) => a.start - b.start);

  let result = "";
  let position = 0;

  for (const { start, end } of ranges) {
    if (end <= position) continue;
    // Trechos sobrepostos viram um `[oculto]` só.
    if (start >= position) result += scanned.slice(position, start) + HIDDEN;
    position = end;
  }

  result += scanned.slice(position);

  return text.length > scanned.length ? `${result}${HIDDEN}` : result;
}
