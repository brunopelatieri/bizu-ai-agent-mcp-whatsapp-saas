import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  index,
  integer,
  json,
  numeric,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  type AiCapability,
  aiCostSources,
  aiKeyOrigins,
  aiModelKinds,
  aiOutcomes,
  aiPurposes,
  aiSurfaces,
  aiUsageKinds,
} from "../../lib/ai/constants";
import { platformOnlyPolicy, scopedPolicy, tenantPolicy } from "../tenant-policy";
import { user } from "./auth";
import { customer } from "./customer";
import { portalUser } from "./portal-auth";
import { organization } from "./tenant";

/**
 * Camada de modelo de IA (`docs/specs/assistant-chat/spec-modelo.md`). As tabelas existem sempre,
 * com o módulo ligado ou não.
 *
 * - `ai_model`: catálogo da plataforma. Nenhum id de modelo mora no código. Só
 *   `src/lib/ai/catalog.ts` lê e escreve.
 * - `ai_usage`: uma linha por turno, **sem conteúdo**, aberta antes da primeira chamada ao
 *   provedor. Só `src/lib/ai/usage-store.ts` escreve.
 * - `ai_usage_month`: a cota do plano (`ai_messages_month`), reivindicada no banco.
 */

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const oneOf = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));
/** Preço em dólar por milhão de tokens, que é o mesmo número em milionésimos de dólar por token. */
const price = (name: string) => numeric(name, { precision: 12, scale: 6 });

export const aiModel = pgTable(
  "ai_model",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Id de um módulo de `src/lib/ai/providers/`. Não registrado: a linha fica, indisponível. */
    provider: text("provider").notNull(),
    /** O id do modelo no provedor (no OpenRouter, `fornecedor/modelo`). */
    modelId: text("model_id").notNull(),
    label: text("label").notNull(),
    kind: text("kind", { enum: aiModelKinds }).notNull().default("chat"),
    enabled: boolean("enabled").notNull().default(true),
    isDefault: boolean("is_default").notNull().default(false),
    capabilities: json("capabilities").$type<AiCapability[]>().notNull().default([]),
    contextTokens: integer("context_tokens").notNull(),
    /** Zero em modelo de vetores, que não gera texto. */
    maxOutputTokens: integer("max_output_tokens").notNull(),
    /** Tamanho do vetor, só em `kind = embedding`. */
    dimensions: integer("dimensions"),
    /** Sem preço de entrada e de saída, o modelo não roda com a chave da plataforma. */
    inputUsdPerMtok: price("input_usd_per_mtok"),
    outputUsdPerMtok: price("output_usd_per_mtok"),
    cacheReadUsdPerMtok: price("cache_read_usd_per_mtok"),
    cacheWriteUsdPerMtok: price("cache_write_usd_per_mtok"),
    /** Modelo reserva. O ciclo é recusado em `catalog.ts`; aqui, só o laço em si mesmo. */
    fallbackModelId: uuid("fallback_model_id").references((): AnyPgColumn => aiModel.id, {
      onDelete: "set null",
    }),
    portalAllowed: boolean("portal_allowed").notNull().default(false),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("ai_model_provider_model_idx").on(table.provider, table.modelId),
    uniqueIndex("ai_model_default_idx").on(table.isDefault).where(sql`${table.isDefault}`),
    check("ai_model_kind_known", sql`${table.kind} in (${oneOf(aiModelKinds)})`),
    check(
      "ai_model_fallback_not_self",
      sql`${table.fallbackModelId} is null or ${table.fallbackModelId} <> ${table.id}`,
    ),
    check(
      "ai_model_tokens_positive",
      sql`${table.contextTokens} > 0 and (${table.maxOutputTokens} > 0 or (${table.kind} = 'embedding' and ${table.maxOutputTokens} = 0))`,
    ),
    check(
      "ai_model_dimensions_by_kind",
      sql`(${table.kind} = 'embedding' and ${table.dimensions} is not null and ${table.dimensions} > 0) or (${table.kind} <> 'embedding' and ${table.dimensions} is null)`,
    ),
    // Modelo de vetores não é padrão do chat nem tem reserva: trocar de modelo no meio misturaria
    // dois espaços de vetores.
    check(
      "ai_model_embedding_not_chat",
      sql`${table.kind} <> 'embedding' or (not ${table.isDefault} and not ${table.portalAllowed} and ${table.fallbackModelId} is null)`,
    ),
    check(
      "ai_model_prices_not_negative",
      sql`coalesce(${table.inputUsdPerMtok}, 0) >= 0 and coalesce(${table.outputUsdPerMtok}, 0) >= 0 and coalesce(${table.cacheReadUsdPerMtok}, 0) >= 0 and coalesce(${table.cacheWriteUsdPerMtok}, 0) >= 0`,
    ),
    platformOnlyPolicy(),
  ],
).enableRLS();

export const aiUsage = pgTable(
  "ai_usage",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Nulo no chat do `/admin`. */
    tenantId: uuid("tenant_id").references(() => organization.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => user.id, { onDelete: "set null" }),
    portalUserId: uuid("portal_user_id").references(() => portalUser.id, { onDelete: "set null" }),
    customerId: uuid("customer_id").references(() => customer.id, { onDelete: "set null" }),
    purpose: text("purpose", { enum: aiPurposes }).notNull(),
    surface: text("surface", { enum: aiSurfaces }).notNull(),
    kind: text("kind", { enum: aiUsageKinds }).notNull().default("message"),
    /** Sem FK: a conversa pode ser apagada e a linha fica. */
    threadId: uuid("thread_id"),
    /** Sem FK: a execução do agente, quando houver (spec dos agentes). */
    runId: uuid("run_id"),
    /** Como rodou: o reserva, se houve troca. */
    provider: text("provider").notNull(),
    modelId: text("model_id").notNull(),
    keyOrigin: text("key_origin", { enum: aiKeyOrigins }).notNull(),
    inputTokens: integer("input_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    /** Milionésimos de dólar. Nulo: chave da organização em modelo sem preço. */
    costMicroUsd: bigint("cost_micro_usd", { mode: "bigint" }),
    costSource: text("cost_source", { enum: aiCostSources }),
    steps: integer("steps").notNull().default(0),
    toolCalls: integer("tool_calls").notNull().default(0),
    outcome: text("outcome", { enum: aiOutcomes }).notNull().default("running"),
    errorCode: text("error_code"),
    durationMs: integer("duration_ms"),
    firstTokenMs: integer("first_token_ms"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("ai_usage_tenant_created_idx").on(table.tenantId, table.createdAt),
    index("ai_usage_created_idx").on(table.createdAt),
    index("ai_usage_customer_created_idx").on(table.customerId, table.createdAt),
    check(
      "ai_usage_single_actor",
      sql`${table.userId} is null or (${table.portalUserId} is null and ${table.customerId} is null)`,
    ),
    check("ai_usage_purpose_known", sql`${table.purpose} in (${oneOf(aiPurposes)})`),
    check("ai_usage_surface_known", sql`${table.surface} in (${oneOf(aiSurfaces)})`),
    check("ai_usage_kind_known", sql`${table.kind} in (${oneOf(aiUsageKinds)})`),
    check("ai_usage_key_origin_known", sql`${table.keyOrigin} in (${oneOf(aiKeyOrigins)})`),
    check("ai_usage_outcome_known", sql`${table.outcome} in (${oneOf(aiOutcomes)})`),
    // Custo sem medida é falha fechada: com a chave da plataforma ele nunca é nulo.
    check(
      "ai_usage_platform_cost_known",
      sql`${table.keyOrigin} <> 'platform' or ${table.costMicroUsd} is not null`,
    ),
    scopedPolicy(),
  ],
).enableRLS();

export const aiUsageMonth = pgTable(
  "ai_usage_month",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** `AAAA-MM`, mês civil em UTC. */
    period: text("period").notNull(),
    messages: integer("messages").notNull().default(0),
    /** Contador do teto mensal do portal, que é do owner, não do plano. */
    portalMessages: integer("portal_messages").notNull().default(0),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.period] }),
    check("ai_usage_month_period_format", sql`${table.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check(
      "ai_usage_month_not_negative",
      sql`${table.messages} >= 0 and ${table.portalMessages} >= 0`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export type AiModelRow = typeof aiModel.$inferSelect;
export type AiUsageRow = typeof aiUsage.$inferSelect;
