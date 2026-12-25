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
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  type AiCapability,
  aiCostSources,
  aiKeyOrigins,
  aiMessageRoles,
  aiMessageStatuses,
  aiModelKinds,
  aiOutcomes,
  aiProviderKeyStatuses,
  aiPurposes,
  aiSurfaces,
  aiThreadScopes,
  aiThreadStatuses,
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
 *
 * E o assistente de chat (`spec-conversa.md`, "Modelo de dados"):
 *
 * - `ai_thread` e `ai_message`: a conversa, **privada da pessoa**. A RLS separa organizações, não
 *   pessoas: só `src/lib/ai-chat/thread-store.ts` lê e escreve, sempre com o dono, e
 *   `src/lib/lgpd/ai-data.ts` exporta e apaga por dono.
 * - `ai_tenant_setting`: o que o owner decidiu. Só `src/lib/ai-chat/settings-store.ts` escreve.
 * - `ai_notice_acceptance`: o aceite do aviso, por pessoa, escopo e organização.
 *
 * E a chave própria (`spec-modelo.md`, "Da organização"): `ai_provider_key`, uma por organização e
 * provedor, cifrada. Só `src/lib/ai/keys.ts` lê e escreve; a LGPD só apaga.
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

export const aiThread = pgTable(
  "ai_thread",
  {
    /** Gerado no navegador: a conversa existe na tela antes do primeiro pedido. */
    id: uuid("id").primaryKey(),
    scope: text("scope", { enum: aiThreadScopes }).notNull(),
    /** Nulo só em `platform`. */
    tenantId: uuid("tenant_id").references(() => organization.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
    portalUserId: uuid("portal_user_id").references(() => portalUser.id, { onDelete: "cascade" }),
    customerId: uuid("customer_id").references(() => customer.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    status: text("status", { enum: aiThreadStatuses }).notNull().default("active"),
    /** O modelo que a pessoa escolheu nesta conversa. Nulo: o da organização ou o da plataforma. */
    modelId: uuid("model_id").references(() => aiModel.id, { onDelete: "set null" }),
    /** Sem FK: o módulo dos agentes pode não existir. */
    agentId: uuid("agent_id"),
    activeTurnId: uuid("active_turn_id"),
    activeTurnAt: timestamptz("active_turn_at"),
    stopRequestedAt: timestamptz("stop_requested_at"),
    /** Há um clique aplicado esperando o modelo continuar. */
    pendingContinue: boolean("pending_continue").notNull().default(false),
    /** Continuações desde a última mensagem da pessoa. */
    continueCount: integer("continue_count").notNull().default(0),
    messageCount: integer("message_count").notNull().default(0),
    lastMessageAt: timestamptz("last_message_at").notNull().defaultNow(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    index("ai_thread_owner_idx").on(
      table.tenantId,
      table.userId,
      table.status,
      table.lastMessageAt.desc(),
    ),
    index("ai_thread_customer_idx").on(
      table.tenantId,
      table.customerId,
      table.lastMessageAt.desc(),
    ),
    // A poda por prazo e a contagem de turnos em curso da pessoa atravessam organizações.
    index("ai_thread_last_message_idx").on(table.lastMessageAt),
    index("ai_thread_active_turn_idx")
      .on(table.userId)
      .where(sql`${table.activeTurnId} is not null`),
    check("ai_thread_status_known", sql`${table.status} in (${oneOf(aiThreadStatuses)})`),
    // Exatamente um dono, coerente com o escopo.
    check(
      "ai_thread_owner_matches_scope",
      sql`case ${table.scope}
        when 'tenant' then ${table.tenantId} is not null and ${table.userId} is not null and ${table.portalUserId} is null and ${table.customerId} is null
        when 'platform' then ${table.tenantId} is null and ${table.userId} is not null and ${table.portalUserId} is null and ${table.customerId} is null
        when 'portal' then ${table.tenantId} is not null and ${table.userId} is null and ${table.portalUserId} is not null and ${table.customerId} is not null
        else false end`,
    ),
    check("ai_thread_title_length", sql`char_length(${table.title}) <= 80`),
    check(
      "ai_thread_turn_consistent",
      sql`(${table.activeTurnId} is null) = (${table.activeTurnAt} is null)`,
    ),
    check(
      "ai_thread_counters_not_negative",
      sql`${table.continueCount} >= 0 and ${table.messageCount} >= 0`,
    ),
    scopedPolicy(),
  ],
).enableRLS();

export const aiMessage = pgTable(
  "ai_message",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => aiThread.id, { onDelete: "cascade" }),
    /** Cópia da conversa, para a policy. */
    tenantId: uuid("tenant_id").references(() => organization.id, { onDelete: "cascade" }),
    seq: integer("seq").notNull(),
    role: text("role", { enum: aiMessageRoles }).notNull(),
    /** As partes da mensagem, já filtradas: sem raciocínio e sem metadados do provedor. */
    parts: json("parts").$type<unknown[]>().notNull().default([]),
    /** Só o texto visível, para a busca. */
    text: text("text").notNull().default(""),
    status: text("status", { enum: aiMessageStatuses }).notNull().default("complete"),
    errorCode: text("error_code"),
    /** `provedor:id` que respondeu. */
    model: text("model"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("ai_message_thread_seq_idx").on(table.threadId, table.seq),
    check("ai_message_role_known", sql`${table.role} in (${oneOf(aiMessageRoles)})`),
    check("ai_message_status_known", sql`${table.status} in (${oneOf(aiMessageStatuses)})`),
    scopedPolicy(),
  ],
).enableRLS();

export const aiTenantSetting = pgTable(
  "ai_tenant_setting",
  {
    tenantId: uuid("tenant_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    termsVersion: text("terms_version"),
    termsAcceptedBy: uuid("terms_accepted_by").references(() => user.id, { onDelete: "set null" }),
    termsAcceptedAt: timestamptz("terms_accepted_at"),
    /** Conjuntos do núcleo de ferramentas (fase AC3). */
    sets: json("sets").$type<string[]>().notNull().default(["basico"]),
    personalDataEnabled: boolean("personal_data_enabled").notNull().default(false),
    writeEnabled: boolean("write_enabled").notNull().default(false),
    deleteEnabled: boolean("delete_enabled").notNull().default(false),
    defaultModelId: uuid("default_model_id").references(() => aiModel.id, { onDelete: "set null" }),
    modelChoiceEnabled: boolean("model_choice_enabled").notNull().default(true),
    instructions: text("instructions").notNull().default(""),
    /** O chat do portal (fase AC8). */
    portalEnabled: boolean("portal_enabled").notNull().default(false),
    portalInstructions: text("portal_instructions").notNull().default(""),
    portalModelId: uuid("portal_model_id").references(() => aiModel.id, { onDelete: "set null" }),
    portalDailyPerCustomer: integer("portal_daily_per_customer").notNull().default(20),
    /** Nulo: sem teto próprio, só a cota da organização. */
    portalMonthlyCap: integer("portal_monthly_cap"),
    updatedBy: uuid("updated_by").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    // Ligada sem termo aceito não existe: a regra também é do banco.
    check(
      "ai_tenant_setting_terms_required",
      sql`not ${table.enabled} or (${table.termsVersion} is not null and ${table.termsAcceptedAt} is not null)`,
    ),
    check("ai_tenant_setting_instructions_length", sql`char_length(${table.instructions}) <= 2000`),
    check(
      "ai_tenant_setting_portal_limits",
      sql`char_length(${table.portalInstructions}) <= 4000 and ${table.portalDailyPerCustomer} between 1 and 200 and coalesce(${table.portalMonthlyCap}, 0) >= 0`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const aiNoticeAcceptance = pgTable(
  "ai_notice_acceptance",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    acceptedAt: timestamptz("accepted_at").notNull().defaultNow(),
    ipHash: text("ip_hash"),
    scope: text("scope", { enum: aiThreadScopes }).notNull(),
    tenantId: uuid("tenant_id").references(() => organization.id, { onDelete: "cascade" }),
    userId: uuid("user_id").references(() => user.id, { onDelete: "cascade" }),
    portalUserId: uuid("portal_user_id").references(() => portalUser.id, { onDelete: "cascade" }),
    version: text("version").notNull(),
  },
  (table) => [
    unique("ai_notice_acceptance_once")
      .on(table.scope, table.tenantId, table.userId, table.portalUserId, table.version)
      .nullsNotDistinct(),
    check(
      "ai_notice_acceptance_owner_matches_scope",
      sql`case ${table.scope}
        when 'tenant' then ${table.tenantId} is not null and ${table.userId} is not null and ${table.portalUserId} is null
        when 'platform' then ${table.tenantId} is null and ${table.userId} is not null and ${table.portalUserId} is null
        when 'portal' then ${table.tenantId} is not null and ${table.userId} is null and ${table.portalUserId} is not null
        else false end`,
    ),
    scopedPolicy(),
  ],
).enableRLS();

export const aiProviderKey = pgTable(
  "ai_provider_key",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Id de um módulo de `src/lib/ai/providers/`. */
    provider: text("provider").notNull(),
    /** Texto de `encryptSecret`, com `aad = ai:<tenantId>:<provider>`. Nunca sai do servidor. */
    encryptedSecret: text("encrypted_secret").notNull(),
    keyVersion: integer("key_version").notNull(),
    /** Os quatro últimos caracteres, para a tela do owner. */
    last4: text("last4").notNull(),
    status: text("status", { enum: aiProviderKeyStatuses }).notNull().default("active"),
    validatedAt: timestamptz("validated_at"),
    invalidAt: timestamptz("invalid_at"),
    createdBy: uuid("created_by").references(() => user.id, { onDelete: "set null" }),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    /**
     * Em milissegundos, a precisão do `Date`: quem invalida a chave compara este valor com o que o
     * turno leu, e um microssegundo a mais no banco faria a comparação nunca casar.
     */
    updatedAt: timestamp("updated_at", { withTimezone: true, precision: 3 })
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    uniqueIndex("ai_provider_key_tenant_provider_idx").on(table.tenantId, table.provider),
    check("ai_provider_key_status_known", sql`${table.status} in (${oneOf(aiProviderKeyStatuses)})`),
    check("ai_provider_key_last4_length", sql`char_length(${table.last4}) <= 4`),
    tenantPolicy(),
  ],
).enableRLS();

export type AiProviderKeyRow = typeof aiProviderKey.$inferSelect;
export type AiModelRow = typeof aiModel.$inferSelect;
export type AiUsageRow = typeof aiUsage.$inferSelect;
export type AiThreadRow = typeof aiThread.$inferSelect;
export type AiMessageRow = typeof aiMessage.$inferSelect;
export type AiTenantSettingRow = typeof aiTenantSetting.$inferSelect;
