import { createHash } from "node:crypto";
import { APIError } from "better-auth/api";
import { and, eq, gt, isNull, lt, or, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { logError } from "@/api/log";
import { type Tx, withPlatformScope, withTenant } from "@/db/rls";
import {
  mcpConnection,
  mcpTenantSetting,
  member,
  oauthRefreshToken,
  organization,
  user,
} from "@/db/schema";
import type { McpTenantToolSet } from "@/db/schema/mcp";
import { revokeConnectionsInTransaction } from "@/lib/auth/mcp-connections";
import { permissionsOf } from "@/lib/auth/permissions";
import { MCP_FEATURE, MCP_PENDING_MINUTES } from "@/lib/billing/constants";
import { hasFeature } from "@/lib/billing/features";
import { getEnv } from "@/lib/env";
import { stillAllowed } from "@/lib/mcp/config";
import { effectiveAccess } from "@/lib/mcp/sets";
import { teamPhoneGatePasses } from "@/lib/phone/gate";
import { loadRoleCatalog } from "@/lib/tenant/roles";

/** A conexão é a verdade: o token só diz qual ela é, e tudo é relido a cada pedido. */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `pending` de mais de 10 minutos não vale: o código dela já venceu. */
const freshPending = () =>
  gt(mcpConnection.createdAt, sql`now() - make_interval(mins => ${MCP_PENDING_MINUTES})`);

/**
 * Os claims próprios do token. A referência não diz a organização, e a tabela tem RLS: a leitura por id
 * atravessa organizações. Conexão revogada não ganha token, nem na renovação.
 */
export async function connectionClaims(referenceId: string | undefined) {
  if (referenceId && UUID.test(referenceId)) {
    const [row] = await withPlatformScope("mcp.claims", (tx) =>
      tx
        .select({ tenantId: mcpConnection.tenantId, status: mcpConnection.status })
        .from(mcpConnection)
        .where(eq(mcpConnection.id, referenceId)),
    );
    if (row?.tenantId && row.status !== "revoked") {
      return { tenant: row.tenantId, conn: referenceId };
    }
  }

  throw new APIError("BAD_REQUEST", {
    error: "invalid_grant",
    error_description: "A autorização não vale mais.",
  });
}

/**
 * O aplicativo trocou o código: a conexão passa a valer e, na mesma transação, a anterior da mesma
 * pessoa, no mesmo aplicativo e organização, dá o lugar. `false`: venceu ou foi revogada nesse meio.
 */
export function activateConnection(id: string) {
  return withPlatformScope("mcp.activate", async (tx) => {
    const [row] = await tx.select().from(mcpConnection).where(eq(mcpConnection.id, id));
    if (!row?.tenantId) return false;

    const { tenantId, userId, clientId } = row;
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`mcp.activate:${tenantId}:${userId}:${clientId}`}, 0))`,
    );
    const [pending] = await tx
      .select({ id: mcpConnection.id })
      .from(mcpConnection)
      .where(and(eq(mcpConnection.id, id), eq(mcpConnection.status, "pending"), freshPending()))
      .for("update");
    if (!pending) return false;

    await revokeConnectionsInTransaction(
      tx,
      { tenantId, userId, clientId },
      { reason: "replaced", by: userId },
      ["active"],
    );
    await tx.update(mcpConnection).set({ status: "active" }).where(eq(mcpConnection.id, id));
    return true;
  });
}

/** Sobrou refresh de uma conexão que não ativou: sai. */
export const dropGrants = (connectionId: string) =>
  getDb().delete(oauthRefreshToken).where(eq(oauthRefreshToken.referenceId, connectionId));

/** Como a biblioteca guarda o refresh e o código. */
export const tokenHash = (token: string) => createHash("sha256").update(token).digest("base64url");

export async function findRefresh(db: Tx | ReturnType<typeof getDb>, token: string) {
  const [row] = await db
    .select({
      referenceId: oauthRefreshToken.referenceId,
      revoked: oauthRefreshToken.revoked,
      rotatedAt: oauthRefreshToken.rotatedAt,
      replayExpiresAt: oauthRefreshToken.rotationReplayExpiresAt,
    })
    .from(oauthRefreshToken)
    .where(eq(oauthRefreshToken.token, tokenHash(token)));

  return row;
}

/**
 * A conexão que um código **já trocado** criou. O refresh guarda o código de origem, também depois de
 * renovado. Sem `offline_access` não há refresh, e o token de acesso vence em 1 hora.
 */
export async function connectionOfSpentCode(code: string) {
  const [row] = await getDb()
    .select({ referenceId: oauthRefreshToken.referenceId })
    .from(oauthRefreshToken)
    .where(eq(oauthRefreshToken.authorizationCodeId, tokenHash(code)))
    .limit(1);

  return row?.referenceId ?? null;
}

export type TokenClaims = {
  sub: string;
  tenant: string;
  conn: string;
  azp: string;
  scopes: readonly string[];
  exp: number;
};

export type LiveConnection = {
  id: string;
  tenantId: string;
  tenantName: string;
  userId: string;
  role: string;
  /** As da pessoa agora, na organização da conexão. */
  permissions: readonly string[];
  clientId: string;
  appName: string;
  canWrite: boolean;
  canRequestDelete: boolean;
  sets: readonly ("basico" | McpTenantToolSet)[];
};

/**
 * O portão de telefone de `requireAuth`, para a organização da **conexão**: a liberação do owner vale
 * só na dele, e a organização aberta na sessão pode ser outra.
 */
export const phoneAllows = async (userId: string, tenantId: string) =>
  !getEnv().PHONE_VERIFICATION_REQUIRED || (await teamPhoneGatePasses(userId, tenantId));

/**
 * Relê a conexão do token na organização dele e confere tudo de novo. `null` para qualquer falha: quem
 * chama responde o mesmo 401. `read_only` segue consultando, como na tela.
 */
export async function currentConnection(claims: TokenClaims): Promise<LiveConnection | null> {
  if (![claims.sub, claims.tenant, claims.conn].every((id) => UUID.test(id))) return null;

  const [row] = await withTenant(claims.tenant, (tx) =>
    tx
      .select({
        connection: mcpConnection,
        setting: mcpTenantSetting,
        tenant: organization,
        role: member.role,
        person: user,
      })
      .from(mcpConnection)
      .innerJoin(mcpTenantSetting, eq(mcpTenantSetting.tenantId, mcpConnection.tenantId))
      .innerJoin(organization, eq(organization.id, mcpConnection.tenantId))
      .innerJoin(user, eq(user.id, mcpConnection.userId))
      .innerJoin(
        member,
        and(eq(member.organizationId, organization.id), eq(member.userId, user.id)),
      )
      .where(eq(mcpConnection.id, claims.conn)),
  );
  if (!row) return null;

  const { connection, setting, tenant, person, role } = row;
  const banned = person.banned && (!person.banExpires || person.banExpires > new Date());
  const { require_2fa: require2fa } = (tenant.settings ?? {}) as { require_2fa?: unknown };
  const needs2fa = String(require2fa) === "true" && !person.twoFactorEnabled;
  const valid =
    connection.status === "active" &&
    connection.scope === "tenant" &&
    connection.tenantId === claims.tenant &&
    connection.userId === claims.sub &&
    connection.clientId === claims.azp &&
    setting.enabled &&
    tenant.status === "active" &&
    tenant.accessMode !== "locked" &&
    !banned &&
    !needs2fa &&
    (person.emailVerified || !getEnv().EMAIL_VERIFICATION_REQUIRED) &&
    stillAllowed(connection);
  if (!valid) return null;

  // Fora da transação: leem o telefone, o plano e os papéis por outras conexões do pool.
  if (!(await phoneAllows(person.id, claims.tenant))) return null;
  if (!(await hasFeature(claims.tenant, MCP_FEATURE))) return null;
  const permissions = permissionsOf(await loadRoleCatalog(claims.tenant), role);
  if (!permissions.includes("assistant:connect")) return null;

  // Só para mostrar o último uso: a falha não recusa um pedido já autorizado.
  await touch(connection).catch((error) => logError("Falha ao gravar o uso do assistente", error));

  return {
    id: connection.id,
    tenantId: claims.tenant,
    tenantName: tenant.name,
    userId: person.id,
    role,
    permissions,
    clientId: connection.clientId,
    appName: connection.appName,
    ...effectiveAccess(connection, setting, claims.scopes),
  };
}

const TOUCH_EVERY_MS = 60_000;

/** `last_used_at`, no máximo uma vez por minuto. */
async function touch({ id, tenantId, lastUsedAt }: typeof mcpConnection.$inferSelect) {
  const limit = new Date(Date.now() - TOUCH_EVERY_MS);
  if (!tenantId || (lastUsedAt && lastUsedAt > limit)) return;

  await withTenant(tenantId, (tx) =>
    tx
      .update(mcpConnection)
      .set({ lastUsedAt: new Date() })
      .where(
        and(
          eq(mcpConnection.id, id),
          or(isNull(mcpConnection.lastUsedAt), lt(mcpConnection.lastUsedAt, limit)),
        ),
      ),
  );
}
