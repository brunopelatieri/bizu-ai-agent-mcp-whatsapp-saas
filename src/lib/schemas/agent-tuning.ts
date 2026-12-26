import { z } from "zod";
import { AGENT_EXAMPLE_LIMITS } from "@/lib/agents/limits";
import {
  AGENT_EXAMPLE_TEXT,
  type AgentExampleSource,
  type AgentExampleStatus,
} from "@/lib/constants/agent-examples";
import type { PersonalDataKind } from "@/lib/privacy/patterns";

/** Contratos dos exemplos dos agentes (`src/api/agent-tuning.ts`), da API e da tela. */

const exampleText = z
  .string()
  .trim()
  .min(1, "Preencha o pedido e a resposta ideal.")
  .max(AGENT_EXAMPLE_TEXT, `Cada texto vai até ${AGENT_EXAMPLE_TEXT} caracteres.`)
  // O Postgres não guarda o caractere nulo.
  .refine((value) => !value.includes("\u0000"), "O texto tem um caractere inválido.");

export const exampleBodySchema = z.strictObject({ input: exampleText, output: exampleText });
export type ExampleBody = z.infer<typeof exampleBodySchema>;

/** O retrato do que a pessoa leu: se o texto mudou no meio, a aprovação é recusada. */
export const approveExampleSchema = z.strictObject({
  contentHash: z.string().regex(/^[0-9a-f]{64}$/),
});

export const orderExamplesSchema = z.strictObject({
  ids: z
    .array(z.uuid())
    .max(AGENT_EXAMPLE_LIMITS.perAgent)
    .refine((ids) => new Set(ids).size === ids.length, "Há itens repetidos."),
});

/** 200 linhas com os dois textos no tamanho máximo, com folga para o JSON. */
export const importExamplesSchema = z.strictObject({
  content: z.string().min(1).max(1_500_000, "O arquivo é grande demais."),
});

/** `as: "case"` chega com a avaliação (EV2). */
export const promoteRunSchema = exampleBodySchema.extend({ as: z.literal("example") });

export const AGENT_EXAMPLE_STATUS_LABELS: Record<AgentExampleStatus, string> = {
  draft: "Rascunho",
  approved: "Aprovado",
  archived: "Arquivado",
};

export const AGENT_EXAMPLE_SOURCE_LABELS: Record<AgentExampleSource, string> = {
  manual: "Digitado",
  playground: "De um teste",
  run: "De uma execução",
  import: "Importado",
};

export const PERSONAL_DATA_LABELS: Record<PersonalDataKind, string> = {
  cpf: "CPF",
  cnpj: "CNPJ",
  card: "cartão",
  email: "e-mail",
  phone: "telefone",
};

export type AgentExampleView = {
  id: string;
  input: string;
  output: string;
  source: AgentExampleSource;
  status: AgentExampleStatus;
  /** Sinais da varredura. Vazio não quer dizer que não há dado pessoal. */
  piiFlags: PersonalDataKind[];
  /** Vai no pedido de aprovação. */
  contentHash: string;
  /** Aprovado e dentro do teto: entra na próxima execução. */
  inPrompt: boolean;
  approvedByName: string | null;
  approvedAt: string | null;
  createdAt: string;
};

export type AgentExampleList = {
  /** Os aprovados na ordem em que entram, depois os rascunhos e os arquivados, do mais novo. */
  examples: AgentExampleView[];
  /** O que entra no pedido ao modelo. */
  prompt: { count: number; characters: number };
};

export type ImportRefusal = {
  line: number;
  reason: "json" | "format" | "too_long" | "credential";
};

export const IMPORT_REFUSAL_LABELS: Record<ImportRefusal["reason"], string> = {
  json: "não é um JSON válido",
  format: "não tem um pedido e uma resposta",
  too_long: `um dos textos passa de ${AGENT_EXAMPLE_TEXT} caracteres`,
  credential: "parece ter uma senha, um token ou uma chave",
};

export type ImportResult = { imported: number; refused: ImportRefusal[] };
