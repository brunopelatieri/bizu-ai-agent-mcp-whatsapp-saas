import { and, asc, count, desc, eq, ilike, like, ne, type SQL, sql } from "drizzle-orm";
import { withPlatformScope, withTenant, type Tx } from "@/db/rls";
import { auditLog, mcpConnection, organization, user } from "@/db/schema";
import { escapeLike } from "@/lib/admin/tenants";
import {
  AUDIT_PAGE_SIZE,
  type AdminAuditQuery,
  type AuditQuery,
} from "@/lib/schemas/security";

/** Leitura de `audit_log`. `ip_hash` não sai daqui: só a investigação direta no banco o usa. */

/**
 * O nome do aplicativo vem só de `mcp_connection`, nunca do `metadata`. O `join` exige a mesma
 * organização: uma origem que aponte para a conexão de outra fica sem nome. Conexão já podada (90
 * dias depois de revogada) também.
 */
const viaConnection = and(
  eq(auditLog.via, "mcp"),
  sql`${mcpConnection.id}::text = ${auditLog.viaId}`,
  eq(mcpConnection.tenantId, auditLog.tenantId),
);

function filtersOf({ actor, action, via, app }: AuditQuery): (SQL | undefined)[] {
  return [
    actor ? eq(auditLog.actorId, actor) : undefined,
    action ? like(auditLog.action, `${escapeLike(action)}%`) : undefined,
    via ? eq(auditLog.via, via) : undefined,
    app ? eq(mcpConnection.appName, app) : undefined,
  ];
}

/** Aplicativos que já foram autorizados, para o filtro da tela. */
async function appNames(tx: Tx, tenantId?: string) {
  const rows = await tx
    .selectDistinct({ name: mcpConnection.appName })
    .from(mcpConnection)
    .where(
      and(
        ne(mcpConnection.status, "pending"),
        tenantId ? eq(mcpConnection.tenantId, tenantId) : undefined,
      ),
    )
    .orderBy(asc(mcpConnection.appName));
  return rows.map((row) => row.name);
}

async function readPage(tx: Tx, where: SQL | undefined, page: number) {
  const items = await tx
    .select({
      id: auditLog.id,
      tenantId: auditLog.tenantId,
      tenantName: organization.name,
      action: auditLog.action,
      actorType: auditLog.actorType,
      actorId: auditLog.actorId,
      actorName: user.name,
      impersonatorId: auditLog.impersonatorId,
      targetType: auditLog.targetType,
      targetId: auditLog.targetId,
      metadata: auditLog.metadata,
      via: auditLog.via,
      app: mcpConnection.appName,
      createdAt: auditLog.createdAt,
    })
    .from(auditLog)
    .leftJoin(user, eq(auditLog.actorId, user.id))
    .leftJoin(organization, eq(auditLog.tenantId, organization.id))
    .leftJoin(mcpConnection, viaConnection)
    .where(where)
    .orderBy(desc(auditLog.createdAt), desc(auditLog.id))
    .limit(AUDIT_PAGE_SIZE)
    .offset((page - 1) * AUDIT_PAGE_SIZE);

  // Os mesmos `join`: os filtros `tenantQ` e `app` olham as tabelas juntadas.
  const [total] = await tx
    .select({ value: count() })
    .from(auditLog)
    .leftJoin(organization, eq(auditLog.tenantId, organization.id))
    .leftJoin(mcpConnection, viaConnection)
    .where(where);

  return { items, total: total?.value ?? 0, page, pageSize: AUDIT_PAGE_SIZE };
}

/**
 * Log do próprio tenant. Quem do suporte agiu fica de fora: o tenant vê que foi o suporte,
 * e a plataforma, em `/admin/auditoria`, vê quem.
 */
export async function listTenantAudit(tenantId: string, query: AuditQuery) {
  const result = await withTenant(tenantId, async (tx) => ({
    ...(await readPage(
      tx,
      and(eq(auditLog.tenantId, tenantId), ...filtersOf(query)),
      query.page,
    )),
    apps: await appNames(tx, tenantId),
  }));

  return {
    ...result,
    items: result.items.map(
      ({ tenantId: _tenant, tenantName: _name, impersonatorId, ...item }) => {
        const support = item.actorType === "platform" || impersonatorId !== null;

        return {
          ...item,
          support,
          actorId: item.actorType === "platform" ? null : item.actorId,
          actorName: item.actorType === "platform" ? null : item.actorName,
        };
      },
    ),
  };
}

/** Atravessa tenants. `tenant_id` nulo são os eventos de conta, como 2FA e sessões. */
export function listPlatformAudit(query: AdminAuditQuery) {
  return withPlatformScope("admin: log de auditoria", async (tx) => ({
    ...(await readPage(
      tx,
      and(
        query.tenant ? eq(auditLog.tenantId, query.tenant) : undefined,
        query.tenantQ
          ? ilike(organization.name, `%${escapeLike(query.tenantQ)}%`)
          : undefined,
        ...filtersOf(query),
      ),
      query.page,
    )),
    apps: await appNames(tx, query.tenant),
  }));
}
