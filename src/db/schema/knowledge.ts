import { sql } from "drizzle-orm";
import { KNOWLEDGE_DIMENSIONS } from "../../lib/ai/constants";
import {
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import { tenantPolicy } from "../tenant-policy";
import { user } from "./auth";
import { file } from "./files";
import { organization } from "./tenant";

/**
 * Base de conhecimento (`docs/specs/agentes/spec-conhecimento.md`). Só `src/lib/knowledge/` e a
 * LGPD do núcleo (`src/lib/lgpd/knowledge-data.ts`) consultam estas tabelas.
 *
 * Os enums moram aqui, e não na pasta do módulo: as tabelas existem com o módulo apagado, e o
 * núcleo ainda exporta e apaga o conteúdo delas. O cliente usa só os tipos (`import type`).
 *
 * As chaves estrangeiras levam `tenant_id` junto: a conferência de FK do Postgres ignora o RLS,
 * e sem ele uma linha poderia apontar para a base de outra organização.
 */

export const knowledgeAudiences = ["internal", "external"] as const;
export const knowledgeBaseStatuses = ["ready", "reindexing"] as const;
export const knowledgeSources = ["file", "text"] as const;
export const knowledgeDocumentStatuses = ["pending", "processing", "ready", "failed"] as const;
export const knowledgeErrorCodes = [
  "NO_TEXT",
  "TOO_LONG",
  "UNSUPPORTED",
  "BASE_FULL",
  "DUPLICATE",
  "EMBEDDING_FAILED",
  "EXTRACT_FAILED",
] as const;
export const knowledgePiiFlags = ["cpf", "cnpj", "card", "email", "phone"] as const;
export { KNOWLEDGE_DIMENSIONS };

export type KnowledgeAudience = (typeof knowledgeAudiences)[number];
export type KnowledgeBaseStatus = (typeof knowledgeBaseStatuses)[number];
export type KnowledgeSource = (typeof knowledgeSources)[number];
export type KnowledgeDocumentStatus = (typeof knowledgeDocumentStatuses)[number];
export type KnowledgeErrorCode = (typeof knowledgeErrorCodes)[number];
export type KnowledgePiiFlag = (typeof knowledgePiiFlags)[number];
/** Onde o trecho está no original: página (PDF), linha (CSV) e a ordem. */
export type KnowledgeChunkMeta = { position: number; page?: number; row?: number };

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const oneOf = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));
const tenantRef = () =>
  uuid("tenant_id")
    .notNull()
    .references(() => organization.id, { onDelete: "cascade" });

export const knowledgeBase = pgTable(
  "knowledge_base",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantRef(),
    name: text("name").notNull(),
    /** O que o modelo lê para escolher a base. */
    description: text("description").notNull().default(""),
    audience: text("audience", { enum: knowledgeAudiences }).notNull().default("internal"),
    /** `provedor:id` de um `ai_model` com `kind = embedding` e 1536 dimensões. */
    embeddingModelRef: text("embedding_model_ref").notNull(),
    /** Só durante a troca de modelo (KB3). */
    embeddingNextModelRef: text("embedding_next_model_ref"),
    status: text("status", { enum: knowledgeBaseStatuses }).notNull().default("ready"),
    documents: integer("documents").notNull().default(0),
    chunks: integer("chunks").notNull().default(0),
    chars: integer("chars").notNull().default(0),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("knowledge_base_tenant_name_idx").on(table.tenantId, sql`lower(${table.name})`),
    unique("knowledge_base_tenant_id_key").on(table.tenantId, table.id),
    check("knowledge_base_name_length", sql`char_length(${table.name}) between 1 and 80`),
    check("knowledge_base_description_length", sql`char_length(${table.description}) <= 1000`),
    check("knowledge_base_audience_known", sql`${table.audience} in (${oneOf(knowledgeAudiences)})`),
    check("knowledge_base_status_known", sql`${table.status} in (${oneOf(knowledgeBaseStatuses)})`),
    check(
      "knowledge_base_counters_not_negative",
      sql`${table.documents} >= 0 and ${table.chunks} >= 0 and ${table.chars} >= 0`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const knowledgeDocument = pgTable(
  "knowledge_document",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantRef(),
    baseId: uuid("base_id").notNull(),
    source: text("source", { enum: knowledgeSources }).notNull(),
    /** A linha de `file` (`owner_type = knowledge_document`). Nula em texto digitado. */
    fileId: uuid("file_id").references(() => file.id, { onDelete: "set null" }),
    /**
     * O original do texto digitado: é o que o job prepara, o que o "tentar de novo" relê e o que a
     * exportação entrega. Nulo em arquivo, cujo original está no armazenamento.
     */
    sourceText: text("source_text"),
    title: text("title").notNull(),
    status: text("status", { enum: knowledgeDocumentStatuses }).notNull().default("pending"),
    errorCode: text("error_code", { enum: knowledgeErrorCodes }),
    /** SHA-256 do texto extraído: documento repetido na mesma base é recusado. */
    contentHash: text("content_hash"),
    chars: integer("chars").notNull().default(0),
    chunks: integer("chunks").notNull().default(0),
    tokens: integer("tokens").notNull().default(0),
    piiFlags: text("pii_flags", { enum: knowledgePiiFlags }).array().notNull().default([]),
    /** Documento com sinal e sem confirmação não entra na busca externa. */
    piiConfirmedAt: timestamptz("pii_confirmed_at"),
    piiConfirmedBy: uuid("pii_confirmed_by").references(() => user.id, { onDelete: "set null" }),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    /** Tentativas desde o último pedido de preparo: quem derruba o job não volta para sempre. */
    attempts: integer("attempts").notNull().default(0),
    /** A varredura vai do mais antigo ao mais novo por aqui: quem não anda vai para o fim. */
    attemptedAt: timestamptz("attempted_at"),
    processedAt: timestamptz("processed_at"),
  },
  (table) => [
    foreignKey({
      name: "knowledge_document_base_fk",
      columns: [table.tenantId, table.baseId],
      foreignColumns: [knowledgeBase.tenantId, knowledgeBase.id],
    }).onDelete("cascade"),
    unique("knowledge_document_tenant_base_id_key").on(table.tenantId, table.baseId, table.id),
    index("knowledge_document_base_created_idx").on(table.tenantId, table.baseId, table.createdAt),
    index("knowledge_document_file_idx").on(table.fileId),
    check("knowledge_document_title_length", sql`char_length(${table.title}) between 1 and 200`),
    check("knowledge_document_source_known", sql`${table.source} in (${oneOf(knowledgeSources)})`),
    check(
      "knowledge_document_status_known",
      sql`${table.status} in (${oneOf(knowledgeDocumentStatuses)})`,
    ),
    check(
      "knowledge_document_error_known",
      sql`${table.errorCode} is null or ${table.errorCode} in (${oneOf(knowledgeErrorCodes)})`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const knowledgeChunk = pgTable(
  "knowledge_chunk",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: tenantRef(),
    baseId: uuid("base_id").notNull(),
    documentId: uuid("document_id").notNull(),
    seq: integer("seq").notNull(),
    content: text("content").notNull(),
    /** `STORAGE PLAIN`, posto à mão na migration: a busca leva metade do tempo (KB0). */
    embedding: vector("embedding", { dimensions: KNOWLEDGE_DIMENSIONS }).notNull(),
    /** Com que modelo o vetor foi gerado. A busca filtra por ele. */
    modelRef: text("model_ref").notNull(),
    /** Só durante a troca de modelo (KB3). Fica com o armazenamento padrão. */
    embeddingNext: vector("embedding_next", { dimensions: KNOWLEDGE_DIMENSIONS }),
    tokens: integer("tokens").notNull().default(0),
    meta: jsonb("meta").$type<KnowledgeChunkMeta>().notNull(),
  },
  (table) => [
    foreignKey({
      name: "knowledge_chunk_document_fk",
      columns: [table.tenantId, table.baseId, table.documentId],
      foreignColumns: [knowledgeDocument.tenantId, knowledgeDocument.baseId, knowledgeDocument.id],
    }).onDelete("cascade"),
    uniqueIndex("knowledge_chunk_document_seq_idx").on(table.documentId, table.seq),
    index("knowledge_chunk_tenant_base_idx").on(table.tenantId, table.baseId),
    tenantPolicy(),
  ],
).enableRLS();

export type KnowledgeBaseRow = typeof knowledgeBase.$inferSelect;
export type KnowledgeDocumentRow = typeof knowledgeDocument.$inferSelect;
export type KnowledgeChunkRow = typeof knowledgeChunk.$inferSelect;
