import { sql } from "drizzle-orm";
import {
  type AnyPgColumn,
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import {
  agentRunModes,
  agentRunStatuses,
  agentStepKinds,
  agentStepStatuses,
} from "../../lib/constants/agent-runs";
import {
  AGENT_EXAMPLE_TEXT,
  agentExampleSources,
  agentExampleStatuses,
} from "../../lib/constants/agent-examples";
import { agentStatuses } from "../../lib/constants/agent-statuses";
import { TOOL_CATEGORIES } from "../../lib/tools/sets";
import { scopedPolicy, tenantPolicy } from "../tenant-policy";
import { user } from "./auth";
import { organization } from "./tenant";

/**
 * Cadastro dos agentes (`docs/specs/agentes/spec-agente.md`). As tabelas existem sempre, com o
 * módulo ligado ou não.
 *
 * - `agent`: o cadastro e o rascunho. `tenant_id` nulo é agente modelo da plataforma (A36).
 * - `agent_version`: o que foi publicado, imutável (trigger na migration; só a anonimização da
 *   LGPD muda `published_by`).
 * - `agent_tenant_setting`: o que o owner permite. Uma linha por organização.
 * - `agent_usage_month`: execuções e respostas do mês, para os limites do plano.
 * - `agent_run`, `agent_run_step`: o que rodou, em nome de quem, com que desfecho e custo. O conteúdo
 *   tem prazo próprio e leitura própria (A20, A41).
 * - `agent_example`: pares de entrada e resposta ideal; só o aprovado entra nas instruções.
 *
 * Só `src/lib/agents/` lê e escreve (`agent_example`, só `src/lib/agent-tuning/`); a LGPD
 * (`src/lib/lgpd/agent-data.ts`) lê e apaga direto.
 */

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });
const oneOf = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));
const author = (name: string) => uuid(name).references(() => user.id, { onDelete: "set null" });

export const agent = pgTable(
  "agent",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Nulo: agente modelo da plataforma. */
    tenantId: uuid("tenant_id").references(() => organization.id, { onDelete: "cascade" }),
    slug: text("slug").notNull(),
    name: text("name").notNull(),
    description: text("description").notNull().default(""),
    status: text("status", { enum: agentStatuses }).notNull().default("draft"),
    activeVersionId: uuid("active_version_id").references((): AnyPgColumn => agentVersion.id, {
      onDelete: "set null",
    }),
    /** Sempre presente, pode estar incompleto; a definição inteira só é exigida na publicação. */
    draft: jsonb("draft").$type<Record<string, unknown>>().notNull(),
    draftUpdatedAt: timestamptz("draft_updated_at").notNull().defaultNow(),
    draftUpdatedBy: author("draft_updated_by"),
    /** A versão ativa que o rascunho partiu de: a tela avisa quando ela muda por baixo. */
    draftBaseVersion: integer("draft_base_version"),
    /** Cópia de modelo (AG6). Sem FK: o modelo pode sumir e a cópia continua. */
    templateAgentId: uuid("template_agent_id"),
    templateVersion: integer("template_version"),
    /** Autonomia e resposta automática: só o owner grava (AG7). */
    autonomousTools: text("autonomous_tools").array().notNull().default(sql`'{}'::text[]`),
    autoReplyAllowed: boolean("auto_reply_allowed").notNull().default(false),
    autonomyUpdatedAt: timestamptz("autonomy_updated_at"),
    autonomyUpdatedBy: author("autonomy_updated_by"),
    createdBy: author("created_by"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
    updatedAt: timestamptz("updated_at")
      .notNull()
      .defaultNow()
      .$onUpdate(() => new Date()),
  },
  (table) => [
    // `NULLS NOT DISTINCT` não existe no Drizzle: os modelos da plataforma têm índice próprio.
    uniqueIndex("agent_tenant_slug_idx").on(table.tenantId, table.slug),
    uniqueIndex("agent_platform_slug_idx").on(table.slug).where(sql`${table.tenantId} is null`),
    index("agent_tenant_status_idx").on(table.tenantId, table.status),
    unique("agent_id_tenant_key").on(table.id, table.tenantId),
    check("agent_status_known", sql`${table.status} in (${oneOf(agentStatuses)})`),
    check("agent_slug_format", sql`${table.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$'`),
    scopedPolicy(),
  ],
).enableRLS();

export const agentVersion = pgTable(
  "agent_version",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agentId: uuid("agent_id")
      .notNull()
      .references(() => agent.id, { onDelete: "cascade" }),
    /** Cópia de `agent.tenant_id`, para a política. */
    tenantId: uuid("tenant_id").references(() => organization.id, { onDelete: "cascade" }),
    number: integer("number").notNull(),
    definition: jsonb("definition").$type<Record<string, unknown>>().notNull(),
    definitionHash: text("definition_hash").notNull(),
    /** Nomes de ferramenta do alcance efetivo na publicação, ordenados. */
    reach: text("reach").array().notNull().default(sql`'{}'::text[]`),
    changeNote: text("change_note"),
    changedFields: text("changed_fields").array().notNull().default(sql`'{}'::text[]`),
    publishedBy: author("published_by"),
    publishedAt: timestamptz("published_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("agent_version_number_idx").on(table.agentId, table.number),
    index("agent_version_tenant_idx").on(table.tenantId),
    check("agent_version_number_positive", sql`${table.number} > 0`),
    // A chave estrangeira ignora o RLS: sem este par, uma versão poderia apontar para o agente de
    // outra organização. Com `tenant_id` nulo (modelo da plataforma) o par não é conferido.
    foreignKey({
      name: "agent_version_same_tenant_fk",
      columns: [table.agentId, table.tenantId],
      foreignColumns: [agent.id, agent.tenantId],
    }).onDelete("cascade"),
    scopedPolicy(),
  ],
).enableRLS();

/** Só `src/lib/agent-tuning/example-store.ts` lê e escreve. Apagado com o agente e com a organização. */
export const agentExample = pgTable(
  "agent_example",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    agentId: uuid("agent_id").notNull(),
    input: text("input").notNull(),
    output: text("output").notNull(),
    source: text("source", { enum: agentExampleSources }).notNull(),
    /** A execução de onde veio. Sem FK: ela é podada por idade e o exemplo fica. */
    sourceRunId: uuid("source_run_id"),
    status: text("status", { enum: agentExampleStatuses }).notNull().default("draft"),
    /** A ordem entre os aprovados; nula nos demais. */
    position: integer("position"),
    /** O que a varredura de padrões achou (`findPersonalData`). Só aviso. */
    piiFlags: text("pii_flags").array().notNull().default(sql`'{}'::text[]`),
    approvedBy: author("approved_by"),
    approvedAt: timestamptz("approved_at"),
    createdBy: author("created_by"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("agent_example_agent_idx").on(table.agentId, table.status, table.position),
    index("agent_example_tenant_idx").on(table.tenantId),
    check("agent_example_status_known", sql`${table.status} in (${oneOf(agentExampleStatuses)})`),
    check("agent_example_source_known", sql`${table.source} in (${oneOf(agentExampleSources)})`),
    check(
      "agent_example_text_size",
      sql`char_length(${table.input}) between 1 and ${sql.raw(String(AGENT_EXAMPLE_TEXT))} and char_length(${table.output}) between 1 and ${sql.raw(String(AGENT_EXAMPLE_TEXT))}`,
    ),
    // Só o aprovado tem lugar na fila, e aprovado sem data de aprovação não existe.
    check(
      "agent_example_approval",
      sql`(${table.status} = 'approved') = (${table.position} is not null) and (${table.status} <> 'approved' or ${table.approvedAt} is not null)`,
    ),
    // A chave estrangeira ignora o RLS: o par impede exemplo no agente de outra organização.
    foreignKey({
      name: "agent_example_same_tenant_fk",
      columns: [table.agentId, table.tenantId],
      foreignColumns: [agent.id, agent.tenantId],
    }).onDelete("cascade"),
    tenantPolicy(),
  ],
).enableRLS();

export const agentTenantSetting = pgTable(
  "agent_tenant_setting",
  {
    tenantId: uuid("tenant_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    /** O teto da organização: nenhum agente passa dele. */
    toolSets: text("tool_sets").array().notNull().default(sql`'{basico}'::text[]`),
    writeEnabled: boolean("write_enabled").notNull().default(false),
    deleteEnabled: boolean("delete_enabled").notNull().default(false),
    personalDataEnabled: boolean("personal_data_enabled").notNull().default(false),
    automationEnabled: boolean("automation_enabled").notNull().default(false),
    autoReplyEnabled: boolean("auto_reply_enabled").notNull().default(false),
    /** Milionésimos de dólar. Nulo: sem teto próprio da organização. */
    monthlyBudgetMicroUsd: bigint("monthly_budget_micro_usd", { mode: "number" }),
    /** Por chave de agente em código (AG6). Ausente: ligado, sem autonomia nem resposta automática. */
    codeAgents: jsonb("code_agents")
      .$type<
        Record<
          string,
          { enabled?: boolean; autonomousTools?: string[]; autoReplyAllowed?: boolean }
        >
      >()
      .notNull()
      .default({}),
    termsVersion: text("terms_version"),
    termsAcceptedBy: author("terms_accepted_by"),
    termsAcceptedAt: timestamptz("terms_accepted_at"),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
    updatedBy: author("updated_by"),
  },
  (table) => [
    check(
      "agent_tenant_setting_budget_not_negative",
      sql`${table.monthlyBudgetMicroUsd} is null or ${table.monthlyBudgetMicroUsd} >= 0`,
    ),
    // Falha fechada no banco: ligado sem aceite do termo não existe.
    check(
      "agent_tenant_setting_enabled_needs_terms",
      sql`not ${table.enabled} or (${table.termsVersion} is not null and ${table.termsAcceptedAt} is not null)`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const agentUsageMonth = pgTable(
  "agent_usage_month",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** `AAAA-MM`, mês civil em UTC. */
    period: text("period").notNull(),
    runs: integer("runs").notNull().default(0),
    replies: integer("replies").notNull().default(0),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.period] }),
    check("agent_usage_month_period_format", sql`${table.period} ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'`),
    check("agent_usage_month_not_negative", sql`${table.runs} >= 0 and ${table.replies} >= 0`),
    tenantPolicy(),
  ],
).enableRLS();

/**
 * Uma execução. Só `src/lib/agents/run-store.ts` lê e escreve; a LGPD apaga direto. `input`, `output` e
 * `state` são conteúdo: só a pessoa da execução e o proprietário leem (A41), e o prazo é curto.
 */
export const agentRun = pgTable(
  "agent_run",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    /** Nulo em agente de código e depois que o agente é excluído. */
    agentId: uuid("agent_id").references(() => agent.id, { onDelete: "set null" }),
    /** A chave do agente de código (AG6). */
    agentKey: text("agent_key"),
    agentName: text("agent_name").notNull(),
    /** Nula em rascunho e em código. Sem FK: a versão some com o agente e o registro fica. */
    agentVersionId: uuid("agent_version_id"),
    definitionHash: text("definition_hash").notNull(),
    examplesHash: text("examples_hash"),
    /** A árvore. Na raiz, `root_run_id` é o próprio id. Sem FK: a poda apaga por idade. */
    parentRunId: uuid("parent_run_id"),
    rootRunId: uuid("root_run_id").notNull(),
    depth: integer("depth").notNull().default(0),
    mode: text("mode", { enum: agentRunModes }).notNull(),
    dryRun: boolean("dry_run").notNull(),
    attended: boolean("attended").notNull(),
    audience: text("audience", { enum: ["internal", "external"] }).notNull(),
    /** A pessoa em nome de quem rodou. Nula só depois da anonimização. */
    userId: author("user_id"),
    triggerId: uuid("trigger_id"),
    threadId: uuid("thread_id"),
    evalRunId: uuid("eval_run_id"),
    /** O registro que a execução recebeu como contexto: por ele a exclusão alcança o conteúdo. */
    subjectType: text("subject_type"),
    subjectId: uuid("subject_id"),
    modelRef: text("model_ref").notNull(),
    overrides: jsonb("overrides").$type<Record<string, unknown>>(),
    status: text("status", { enum: agentRunStatuses }).notNull(),
    /** Código estável; nulo em `succeeded`. */
    outcomeCode: text("outcome_code"),
    input: text("input"),
    output: text("output"),
    /** Mensagens para continuar depois de uma decisão (AG3). Nenhuma rota devolve. */
    state: jsonb("state").$type<unknown>(),
    continueCount: integer("continue_count").notNull().default(0),
    steps: integer("steps").notNull().default(0),
    toolCalls: integer("tool_calls").notNull().default(0),
    writes: integer("writes").notNull().default(0),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    /** Milionésimos de dólar. Nulo: chave da organização em modelo sem preço. */
    costMicroUsd: bigint("cost_micro_usd", { mode: "bigint" }),
    cancelRequestedAt: timestamptz("cancel_requested_at"),
    startedAt: timestamptz("started_at"),
    finishedAt: timestamptz("finished_at"),
    contentPrunedAt: timestamptz("content_pruned_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    index("agent_run_tenant_created_idx").on(table.tenantId, table.createdAt),
    index("agent_run_tenant_agent_idx").on(table.tenantId, table.agentId, table.createdAt),
    index("agent_run_root_idx").on(table.rootRunId),
    index("agent_run_tenant_user_idx").on(table.tenantId, table.userId, table.status),
    index("agent_run_subject_idx").on(
      table.tenantId,
      table.subjectType,
      table.subjectId,
      table.createdAt,
    ),
    // A poda e a varredura percorrem todas as organizações.
    index("agent_run_created_idx").on(table.createdAt),
    index("agent_run_user_idx").on(table.userId),
    index("agent_run_agent_idx").on(table.agentId),
    unique("agent_run_id_tenant_key").on(table.id, table.tenantId),
    check("agent_run_mode_known", sql`${table.mode} in (${oneOf(agentRunModes)})`),
    check("agent_run_status_known", sql`${table.status} in (${oneOf(agentRunStatuses)})`),
    check("agent_run_audience_known", sql`${table.audience} in ('internal', 'external')`),
    check("agent_run_subject_pair", sql`(${table.subjectType} is null) = (${table.subjectId} is null)`),
    // Avaliação nunca altera dado (spec-execucao, "Em nome de quem").
    check("agent_run_eval_simulated", sql`${table.mode} <> 'eval' or ${table.dryRun}`),
    // O texto da conversa mora em `ai_message`, privado da pessoa (A20).
    check(
      "agent_run_chat_without_content",
      sql`${table.mode} <> 'chat' or (${table.input} is null and ${table.output} is null)`,
    ),
    check(
      "agent_run_counts_not_negative",
      sql`${table.steps} >= 0 and ${table.toolCalls} >= 0 and ${table.writes} >= 0 and ${table.inputTokens} >= 0 and ${table.outputTokens} >= 0 and ${table.depth} >= 0`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

export const agentRunStep = pgTable(
  "agent_run_step",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    runId: uuid("run_id").notNull(),
    seq: integer("seq").notNull(),
    kind: text("kind", { enum: agentStepKinds }).notNull(),
    toolName: text("tool_name"),
    toolCategory: text("tool_category", { enum: TOOL_CATEGORIES }),
    /** Sem FK: são tabelas do núcleo, com prazo próprio. */
    toolCallId: uuid("tool_call_id"),
    confirmationId: uuid("confirmation_id"),
    approvalId: uuid("approval_id"),
    childRunId: uuid("child_run_id"),
    status: text("status", { enum: agentStepStatuses }).notNull(),
    errorCode: text("error_code"),
    durationMs: integer("duration_ms"),
    inputTokens: integer("input_tokens"),
    outputTokens: integer("output_tokens"),
    costMicroUsd: bigint("cost_micro_usd", { mode: "bigint" }),
    /** A cópia **para exibir**, já mascarada e cortada. */
    content: jsonb("content").$type<Record<string, unknown>>(),
    /** Argumentos exatos da escrita que espera decisão (AG3). Nenhuma rota devolve. */
    pendingArgs: jsonb("pending_args").$type<unknown>(),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("agent_run_step_seq_idx").on(table.runId, table.seq),
    index("agent_run_step_tenant_idx").on(table.tenantId),
    check("agent_run_step_kind_known", sql`${table.kind} in (${oneOf(agentStepKinds)})`),
    check("agent_run_step_status_known", sql`${table.status} in (${oneOf(agentStepStatuses)})`),
    check("agent_run_step_seq_positive", sql`${table.seq} > 0`),
    // A chave estrangeira ignora o RLS: o par impede passo na execução de outra organização.
    foreignKey({
      name: "agent_run_step_same_tenant_fk",
      columns: [table.runId, table.tenantId],
      foreignColumns: [agentRun.id, agentRun.tenantId],
    }).onDelete("cascade"),
    tenantPolicy(),
  ],
).enableRLS();

export type AgentRow = typeof agent.$inferSelect;
export type AgentVersionRow = typeof agentVersion.$inferSelect;
export type AgentTenantSettingRow = typeof agentTenantSetting.$inferSelect;
export type AgentExampleRow = typeof agentExample.$inferSelect;
export type AgentRunRow = typeof agentRun.$inferSelect;
export type AgentRunStepRow = typeof agentRunStep.$inferSelect;
