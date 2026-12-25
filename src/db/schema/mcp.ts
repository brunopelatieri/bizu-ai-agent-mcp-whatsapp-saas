import { sql } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { scopedPolicy, tenantPolicy } from "../tenant-policy";
import { user } from "./auth";
import { organization } from "./tenant";

/**
 * Assistentes de terceiros pelo MCP (`docs/specs/mcp/spec-autorizacao.md`, "Dados"). As tabelas são do
 * núcleo: continuam aqui, com a LGPD delas, também com o módulo desligado ou apagado.
 */

const timestamptz = (name: string) => timestamp(name, { withTimezone: true });

export const mcpConnectionScopes = ["tenant", "platform"] as const;
export type McpConnectionScope = (typeof mcpConnectionScopes)[number];

/** `pending`: autorizada na tela, à espera de o aplicativo trocar o código. */
export const mcpConnectionStatuses = ["pending", "active", "revoked"] as const;
export type McpConnectionStatus = (typeof mcpConnectionStatuses)[number];

export const mcpRevokeReasons = [
  "user",
  "owner",
  "platform",
  "app",
  "password",
  "member_removed",
  "account_deleted",
  /** Outra autorização da mesma pessoa, no mesmo aplicativo e organização, tomou o lugar. */
  "replaced",
  /** Um refresh já trocado voltou fora da tolerância: sinal de cópia. */
  "replay",
] as const;
export type McpRevokeReason = (typeof mcpRevokeReasons)[number];

/**
 * Áreas que uma conexão de organização pode ter, além do `basico`, que vale sempre. Conjunto novo é uma
 * linha aqui e a migration que amplia os `CHECK` (`docs/specs/mcp/spec-ferramentas.md`, "Conjuntos").
 */
export const mcpTenantToolSets = [
  "clientes",
  "atendimento",
  "organizacao",
  "conhecimento",
] as const;
export type McpTenantToolSet = (typeof mcpTenantToolSets)[number];

/** O único conjunto da conexão da plataforma (fase M7). */
export const MCP_PLATFORM_TOOL_SET = "plataforma";

const known = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));

/** O teto da organização: nenhuma conexão passa dele. */
export const mcpTenantSetting = pgTable(
  "mcp_tenant_setting",
  {
    tenantId: uuid("tenant_id")
      .primaryKey()
      .references(() => organization.id, { onDelete: "cascade" }),
    enabled: boolean("enabled").notNull().default(false),
    writeEnabled: boolean("write_enabled").notNull().default(false),
    /** Assistentes podem **pedir** exclusão; quem exclui é a pessoa, na tela. */
    deleteEnabled: boolean("delete_enabled").notNull().default(false),
    /** Áreas liberadas além do `basico`. */
    sets: text("sets").array().notNull().default(sql`'{}'::text[]`),
    personalDataEnabled: boolean("personal_data_enabled").notNull().default(false),
    termsVersion: text("terms_version"),
    termsAcceptedBy: uuid("terms_accepted_by").references(() => user.id, {
      onDelete: "set null",
    }),
    termsAcceptedAt: timestamptz("terms_accepted_at"),
    updatedBy: uuid("updated_by").references(() => user.id, { onDelete: "set null" }),
    updatedAt: timestamptz("updated_at").notNull().defaultNow(),
  },
  (table) => [
    // Falha fechada no banco: ligado sem aceite do termo não existe.
    check(
      "mcp_tenant_setting_enabled_needs_terms",
      sql`not ${table.enabled} or (${table.termsVersion} is not null and ${table.termsAcceptedAt} is not null)`,
    ),
    check(
      "mcp_tenant_setting_sets_known",
      sql`${table.sets} <@ array[${known(mcpTenantToolSets)}]::text[]`,
    ),
    tenantPolicy(),
  ],
).enableRLS();

/**
 * Uma autorização dada por uma pessoa a um aplicativo, em uma organização (ou na plataforma, fase M7).
 * O `id` é o claim `conn` do token e o `reference_id` das tabelas do provedor.
 *
 * O índice único `mcp_connection_active_idx` (uma ativa por escopo, organização, pessoa e aplicativo)
 * está na migration, à mão: o Drizzle não gera `NULLS NOT DISTINCT` em índice.
 */
export const mcpConnection = pgTable(
  "mcp_connection",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    scope: text("scope").$type<McpConnectionScope>().notNull().default("tenant"),
    tenantId: uuid("tenant_id").references(() => organization.id, { onDelete: "cascade" }),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    clientId: text("client_id").notNull(),
    /** Declarado pelo aplicativo: só para mostrar. Quem vale é a origem. */
    appName: text("app_name").notNull(),
    appOrigin: text("app_origin").notNull(),
    writeEnabled: boolean("write_enabled").notNull().default(false),
    deleteEnabled: boolean("delete_enabled").notNull().default(false),
    sets: text("sets").array().notNull().default(sql`'{}'::text[]`),
    termsVersion: text("terms_version").notNull(),
    termsAcceptedAt: timestamptz("terms_accepted_at").notNull(),
    status: text("status").$type<McpConnectionStatus>().notNull().default("pending"),
    revokedAt: timestamptz("revoked_at"),
    /** Nulo quando quem revogou foi o sistema ou o próprio aplicativo. */
    revokedBy: uuid("revoked_by").references(() => user.id, { onDelete: "set null" }),
    revokedReason: text("revoked_reason").$type<McpRevokeReason>(),
    lastUsedAt: timestamptz("last_used_at"),
    createdAt: timestamptz("created_at").notNull().defaultNow(),
  },
  (table) => [
    check(
      "mcp_connection_scope_tenant",
      sql`(${table.scope} = 'tenant' and ${table.tenantId} is not null) or (${table.scope} = 'platform' and ${table.tenantId} is null)`,
    ),
    // A da plataforma só consulta, e só vê o conjunto dela.
    check(
      "mcp_connection_sets_known",
      sql`(${table.scope} = 'tenant' and ${table.sets} <@ array[${known(mcpTenantToolSets)}]::text[]) or (${table.scope} = 'platform' and ${table.sets} = array['${sql.raw(MCP_PLATFORM_TOOL_SET)}']::text[] and not ${table.writeEnabled} and not ${table.deleteEnabled})`,
    ),
    check(
      "mcp_connection_status_known",
      sql`${table.status} in (${known(mcpConnectionStatuses)})`,
    ),
    check(
      "mcp_connection_revoked_reason",
      sql`(${table.status} = 'revoked') = (${table.revokedReason} is not null and ${table.revokedAt} is not null)`,
    ),
    check(
      "mcp_connection_reason_known",
      sql`${table.revokedReason} is null or ${table.revokedReason} in (${known(mcpRevokeReasons)})`,
    ),
    index("mcp_connection_tenant_idx").on(table.tenantId, table.status),
    index("mcp_connection_user_idx").on(table.userId),
    scopedPolicy(),
  ],
).enableRLS();
