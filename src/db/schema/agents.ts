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
import { agentStatuses } from "../../lib/constants/agent-statuses";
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
 *
 * Só `src/lib/agents/` lê e escreve; a LGPD (`src/lib/lgpd/agent-data.ts`) lê e apaga direto.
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

export type AgentRow = typeof agent.$inferSelect;
export type AgentVersionRow = typeof agentVersion.$inferSelect;
export type AgentTenantSettingRow = typeof agentTenantSetting.$inferSelect;
