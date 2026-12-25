import { sql } from "drizzle-orm";
import {
  check,
  index,
  jsonb,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core";
import { scopedPolicy } from "../tenant-policy";
import { organization } from "./tenant";

export const auditActorTypes = [
  "user",
  "portal_user",
  "system",
  "platform",
] as const;
export type AuditActorType = (typeof auditActorTypes)[number];

/** Por onde a pessoa agiu sem estar na tela. Espelha `PrincipalVia` (`src/lib/auth/principal.ts`). */
export const auditVias = ["mcp", "assistant", "agent"] as const;

/**
 * Trilha de auditoria. `tenant_id` nulo marca evento fora de tenant (autenticação),
 * visível só com `withPlatformScope`. `metadata` guarda ids e enums, nunca dado pessoal.
 */
export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    tenantId: uuid("tenant_id").references(() => organization.id, {
      onDelete: "set null",
    }),
    actorType: text("actor_type", { enum: auditActorTypes }).notNull(),
    actorId: uuid("actor_id"),
    impersonatorId: uuid("impersonator_id"),
    // Ação feita por um assistente ou agente em nome de `actor_id`. `via_id` é a conexão MCP, a
    // conversa ou o agente: texto, como `target_id`, porque cada origem tem a sua tabela.
    via: text("via", { enum: auditVias }),
    viaId: text("via_id"),
    action: text("action").notNull(),
    targetType: text("target_type"),
    targetId: text("target_id"),
    metadata: jsonb("metadata").notNull().default({}),
    ipHash: text("ip_hash"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("audit_log_tenant_created_idx").on(table.tenantId, table.createdAt),
    index("audit_log_actor_id_idx").on(table.actorId),
    // Evento da plataforma (`tenant_id` nulo) grava e lê dentro de `withPlatformData`.
    scopedPolicy(),
    check("audit_log_via_check", sql`${table.via} in ('mcp', 'assistant', 'agent')`),
    check("audit_log_via_pair_check", sql`(${table.via} is null) = (${table.viaId} is null)`),
  ],
).enableRLS();
