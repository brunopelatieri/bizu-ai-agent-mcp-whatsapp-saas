import { sql } from "drizzle-orm";
import { check, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import {
  TOOL_CATEGORIES,
  TOOL_CONFIRMATION_STATUSES,
  TOOL_ORIGINS,
  TOOL_OUTCOMES,
  type ToolCategory,
  type ToolConfirmationStatus,
  type ToolOrigin,
  type ToolOutcome,
} from "../../lib/tools/sets";
import { scopedPolicy, tenantPolicy } from "../tenant-policy";
import { user } from "./auth";
import { portalUser } from "./portal-auth";
import { organization } from "./tenant";

/**
 * Tabelas do núcleo de ferramentas (`docs/specs/mcp/spec-ferramentas.md`, "Tabelas"). São do núcleo:
 * servem ao MCP, ao chat e aos agentes, e ficam com qualquer um deles apagado.
 */

const known = (values: readonly string[]) =>
  sql.raw(values.map((value) => `'${value}'`).join(", "));

/**
 * Uma linha por chamada de ferramenta, **sem argumentos e sem resultado**. Só
 * `src/lib/tools/call-store.ts` escreve; a poda é por `TOOL_CALL_RETENTION_DAYS`.
 */
export const toolCall = pgTable(
  "tool_call",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Nulo na conexão da plataforma. */
    tenantId: uuid("tenant_id").references(() => organization.id, { onDelete: "cascade" }),
    via: text("via").$type<ToolOrigin>().notNull(),
    /** Conexão, conversa ou agente. Sem FK: aponta para tabelas de módulos diferentes. */
    viaId: uuid("via_id").notNull(),
    /** Nulo no portal, e depois que a pessoa sai. */
    userId: uuid("user_id").references(() => user.id, { onDelete: "set null" }),
    portalUserId: uuid("portal_user_id").references(() => portalUser.id, { onDelete: "set null" }),
    tool: text("tool").notNull(),
    category: text("category").$type<ToolCategory>().notNull(),
    outcome: text("outcome").$type<ToolOutcome>().notNull(),
    /** O código da recusa ou do erro. Nunca a mensagem. */
    code: text("code"),
    durationMs: integer("duration_ms").notNull(),
    /** Execução de agente. Sem FK. */
    runId: uuid("run_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("tool_call_via_known", sql`${table.via} in (${known(TOOL_ORIGINS)})`),
    check("tool_call_category_known", sql`${table.category} in (${known(TOOL_CATEGORIES)})`),
    check("tool_call_outcome_known", sql`${table.outcome} in (${known(TOOL_OUTCOMES)})`),
    check(
      "tool_call_one_person",
      sql`${table.userId} is null or ${table.portalUserId} is null`,
    ),
    index("tool_call_origin_idx").on(table.tenantId, table.viaId, table.createdAt.desc().nullsFirst()),
    // A poda e o "apagar a pessoa" varrem a tabela inteira.
    index("tool_call_created_idx").on(table.createdAt),
    index("tool_call_user_idx").on(table.userId),
    index("tool_call_portal_user_idx").on(table.portalUserId),
    scopedPolicy(),
  ],
).enableRLS();

/**
 * Uma confirmação pedida, **sem os argumentos e sem o resumo**: só os hashes. Quem escreve é
 * `src/lib/tools/confirmation-store.ts`; a poda é das vencidas há mais de um dia.
 */
export const toolConfirmation = pgTable(
  "tool_confirmation",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => organization.id, { onDelete: "cascade" }),
    via: text("via").$type<ToolOrigin>().notNull(),
    /** Conexão, conversa ou agente. Sem FK; quem revoga a origem apaga as pendências dela. */
    viaId: uuid("via_id").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    tool: text("tool").notNull(),
    /** SHA-256 do código. O código em si só existe na resposta que o entregou. */
    tokenHash: text("token_hash").notNull().unique(),
    /** SHA-256 dos argumentos e do estado que a ferramenta leu. */
    argumentsHash: text("arguments_hash").notNull(),
    status: text("status").$type<ToolConfirmationStatus>().notNull().default("pending"),
    /** O código da falha. Nunca a mensagem. */
    outcomeCode: text("outcome_code"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    check("tool_confirmation_via_known", sql`${table.via} in (${known(TOOL_ORIGINS)})`),
    check(
      "tool_confirmation_status_known",
      sql`${table.status} in (${known(TOOL_CONFIRMATION_STATUSES)})`,
    ),
    index("tool_confirmation_origin_idx").on(table.tenantId, table.viaId),
    // A poda e o "apagar a pessoa" varrem a tabela inteira.
    index("tool_confirmation_expires_idx").on(table.expiresAt),
    index("tool_confirmation_user_idx").on(table.userId),
    tenantPolicy(),
  ],
).enableRLS();
