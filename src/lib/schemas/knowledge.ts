import { z } from "zod";
import type {
  KnowledgeAudience,
  KnowledgeBaseStatus,
  KnowledgeDocumentStatus,
  KnowledgeErrorCode,
  KnowledgePiiFlag,
  KnowledgeSource,
} from "@/db/schema/knowledge";
import { confirmIdentitySchema } from "@/lib/schemas/lgpd";

/** Contratos de `/api/knowledge/*`, usados pela API e pelas telas de `/app/conhecimento`. */

export const KNOWLEDGE_NAME_MAX = 80;
export const KNOWLEDGE_DESCRIPTION_MAX = 500;
export const KNOWLEDGE_TITLE_MAX = 200;

const audience = z.enum(["internal", "external"]);
const name = z
  .string()
  .trim()
  .min(1, "Informe o nome da base.")
  .max(KNOWLEDGE_NAME_MAX, "Nome grande demais.");
const description = z.string().trim().max(KNOWLEDGE_DESCRIPTION_MAX, "Descrição grande demais.");
export const titleSchema = z
  .string()
  .trim()
  .min(1, "Informe o título.")
  .max(KNOWLEDGE_TITLE_MAX, "Título grande demais.");

export const createBaseSchema = z.strictObject({
  name,
  description: description.default(""),
  audience: audience.default("internal"),
  embeddingModelRef: z.string().min(3).max(200),
  /** Senha (e código, com 2FA): pedida quando a base responde a clientes. */
  identity: confirmIdentitySchema.optional(),
});

/** Sem o modelo de vetores: a troca é um trabalho à parte, que refaz os trechos. */
export const updateBaseSchema = z.strictObject({
  name: name.optional(),
  description: description.optional(),
  audience: audience.optional(),
  identity: confirmIdentitySchema.optional(),
});

export const textDocumentSchema = z.strictObject({
  title: titleSchema,
  text: z.string().min(1, "Escreva o texto."),
});

export const reindexSchema = z.strictObject({ modelRef: z.string().min(3).max(200) });

export const findSchema = z.strictObject({
  text: z.string().trim().min(3, "Procure por pelo menos 3 caracteres.").max(200),
});

export const SEARCH_QUERY_MAX = 500;
export const SEARCH_DEFAULT_RESULTS = 6;
export const SEARCH_MAX_RESULTS = 12;

/** `GET /api/knowledge/search`. `baseIds` repete na URL; um valor só chega como texto. */
export const searchQuerySchema = z.object({
  q: z
    .string()
    .trim()
    .min(1, "Escreva o que procurar.")
    .max(SEARCH_QUERY_MAX, "A pergunta é grande demais."),
  baseIds: z.preprocess(
    (value) => (value === undefined ? undefined : [value].flat()),
    z.array(z.uuid("Base inválida.")).max(100, "Bases demais.").optional(),
  ),
  limit: z.coerce.number().int().min(1).max(SEARCH_MAX_RESULTS).default(SEARCH_DEFAULT_RESULTS),
});

export type KnowledgeSearchMatch = {
  content: string;
  /** Semelhança de cosseno: 1 é o mesmo sentido. */
  relevance: number;
  /** Página, em PDF. */
  page?: number;
  base: { id: string; name: string };
  document: { id: string; title: string };
};

export type KnowledgeSearchResult = {
  matches: KnowledgeSearchMatch[];
  /** Bases que passaram do teto de trechos por consulta: não foram lidas. */
  skippedBases: { id: string; name: string }[];
};

export const pageQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export type KnowledgeBaseView = {
  id: string;
  name: string;
  description: string;
  audience: KnowledgeAudience;
  status: KnowledgeBaseStatus;
  embeddingModelRef: string;
  documents: number;
  chunks: number;
  createdAt: string;
};

export type KnowledgeBaseListItem = KnowledgeBaseView & { flagged: number };

export type KnowledgeBaseList = {
  bases: KnowledgeBaseListItem[];
  /** `null`: o plano não tem a base de conhecimento. */
  limits: { bases: number; documents: number } | null;
  documentsUsed: number;
};

export type KnowledgeDocumentView = {
  id: string;
  baseId: string;
  source: KnowledgeSource;
  title: string;
  status: KnowledgeDocumentStatus;
  errorCode: KnowledgeErrorCode | null;
  chars: number;
  chunks: number;
  piiFlags: KnowledgePiiFlag[];
  piiConfirmedAt: string | null;
  createdAt: string;
  processedAt: string | null;
};

export type KnowledgeChunkView = {
  id: string;
  seq: number;
  content: string;
  meta: { position: number; page?: number; row?: number };
};

export const KNOWLEDGE_STATUS_LABELS: Record<KnowledgeDocumentStatus, string> = {
  pending: "Na fila",
  processing: "Processando",
  ready: "Pronto",
  failed: "Falhou",
};

export const KNOWLEDGE_ERROR_LABELS: Record<KnowledgeErrorCode, string> = {
  NO_TEXT: "Não há texto para ler (PDF digitalizado não serve: não há leitura de imagem).",
  TOO_LONG: "O documento é grande demais.",
  UNSUPPORTED: "Este arquivo não pode ser lido. Texto, CSV e JSON precisam estar em UTF-8; PDF não pode ter senha.",
  BASE_FULL: "A base atingiu o limite de trechos.",
  DUPLICATE: "Este conteúdo já está nesta base.",
  EMBEDDING_FAILED: "Não foi possível preparar o texto com o modelo de vetores.",
  EXTRACT_FAILED: "Não foi possível ler o arquivo.",
};

export const KNOWLEDGE_PII_LABELS: Record<KnowledgePiiFlag, string> = {
  cpf: "CPF",
  cnpj: "CNPJ",
  card: "cartão",
  email: "e-mail",
  phone: "telefone",
};

export const KNOWLEDGE_AUDIENCE_LABELS: Record<KnowledgeAudience, string> = {
  internal: "Só a equipe",
  external: "Responde a clientes",
};

/** A troca do modelo de vetores de uma base: o que dá para escolher e como anda a que está em curso. */
export type KnowledgeReindexView = {
  status: KnowledgeBaseStatus;
  currentModel: { ref: string; label: string };
  nextModel: { ref: string; label: string } | null;
  /** Trechos da base e quantos já têm o vetor do modelo novo. */
  chunks: number;
  done: number;
  /** Estimativa pelo tamanho do texto. */
  tokens: number;
  /** Os outros modelos. `costUsd` nulo: modelo sem preço no catálogo. */
  options: Array<{ ref: string; label: string; costUsd: number | null }>;
  /** Uma troca por base a cada 24 horas; nulo quando já dá para começar. */
  availableAt: string | null;
  /** Como terminou a última troca. `reason` é o código da falha. */
  lastRun: { outcome: "done" | "cancelled" | "failed"; reason: string | null; at: string } | null;
};
