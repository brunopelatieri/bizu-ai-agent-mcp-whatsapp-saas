import { and, desc, eq, inArray, isNull, like, lt, notInArray, or, sql } from "drizzle-orm";
import { type Tx, withPlatformScope } from "@/db/rls";
import {
  mcpConnection,
  mcpTenantSetting,
  oauthAccessToken,
  oauthClient,
  oauthClientAssertion,
  oauthConsent,
  oauthRefreshToken,
  organization,
  platformSetting,
} from "@/db/schema";
import { revokeConnectionsInTransaction } from "@/lib/auth/mcp-connections";
import { MCP_PENDING_MINUTES } from "@/lib/billing/constants";

/**
 * As conexões de assistentes na exportação, na exclusão e na poda. Fica no **núcleo**: não importa
 * `src/lib/mcp/`, e continua valendo com o módulo desligado ou removido.
 */

/** O que a pessoa conectou, em todas as organizações. Sem token e sem id. */
export async function connectionsForExport(tx: Tx, userId: string) {
  return tx
    .select({
      aplicativo: mcpConnection.appName,
      origem: mcpConnection.appOrigin,
      organizacao: organization.name,
      editar: mcpConnection.writeEnabled,
      pedirExclusao: mcpConnection.deleteEnabled,
      areas: mcpConnection.sets,
      situacao: mcpConnection.status,
      autorizadaEm: mcpConnection.createdAt,
      ultimoUso: mcpConnection.lastUsedAt,
      desconectadaEm: mcpConnection.revokedAt,
      versaoDoTermo: mcpConnection.termsVersion,
    })
    .from(mcpConnection)
    .leftJoin(organization, eq(organization.id, mcpConnection.tenantId))
    .where(eq(mcpConnection.userId, userId))
    .orderBy(desc(mcpConnection.createdAt));
}

/**
 * Pessoa anonimizada: a linha de `user` fica, então o `cascade` não dispara. As conexões caem e as
 * concessões somem; o registro da conexão sai com a retenção.
 */
export async function eraseUserConnections(tx: Tx, userId: string) {
  await revokeConnectionsInTransaction(tx, { userId }, { reason: "account_deleted" });
  await tx.delete(oauthAccessToken).where(eq(oauthAccessToken.userId, userId));
  await tx.delete(oauthRefreshToken).where(eq(oauthRefreshToken.userId, userId));
  await tx.delete(oauthConsent).where(eq(oauthConsent.userId, userId));
  await tx.update(mcpConnection).set({ revokedBy: null }).where(eq(mcpConnection.revokedBy, userId));
  await tx
    .update(mcpTenantSetting)
    .set({ termsAcceptedBy: null })
    .where(eq(mcpTenantSetting.termsAcceptedBy, userId));
  await tx
    .update(mcpTenantSetting)
    .set({ updatedBy: null })
    .where(eq(mcpTenantSetting.updatedBy, userId));
  // Quem ligou a conexão da plataforma e aceitou o termo dela. A data e a versão ficam.
  await tx
    .update(platformSetting)
    .set({ updatedBy: null })
    .where(and(like(platformSetting.key, "mcp\\_platform\\_%"), eq(platformSetting.updatedBy, userId)));
}

/** `reference_id` é texto: guarda o id da conexão. */
async function deleteConnections(tx: Tx, ids: string[]) {
  if (ids.length === 0) return 0;

  await tx.delete(oauthRefreshToken).where(inArray(oauthRefreshToken.referenceId, ids));
  await tx.delete(oauthConsent).where(inArray(oauthConsent.referenceId, ids));
  await tx.delete(mcpConnection).where(inArray(mcpConnection.id, ids));
  return ids.length;
}

/** Organização excluída: a linha dela fica anonimizada, então o `cascade` não faria isso. */
export async function purgeTenantConnections(tx: Tx, tenantId: string) {
  const rows = await tx
    .select({ id: mcpConnection.id })
    .from(mcpConnection)
    .where(eq(mcpConnection.tenantId, tenantId));

  await deleteConnections(tx, rows.map(({ id }) => id));
  await tx.delete(mcpTenantSetting).where(eq(mcpTenantSetting.tenantId, tenantId));
}

export const MCP_REVOKED_RETENTION_DAYS = 90;

/**
 * Poda: autorização que o aplicativo não concluiu, conexão desligada há mais de 90 dias, concessão
 * vencida ou órfã e aplicativo de registro dinâmico que não conectou em 24 h. O `client_id` por
 * documento é um endereço e fica: apagá-lo só refaria a busca. Devolve quantas conexões apagou.
 */
export async function pruneConnections(now: Date) {
  const at = sql`${now.toISOString()}::timestamptz`;

  return withPlatformScope("mcp.prune", async (tx) => {
    const stale = await tx
      .select({ id: mcpConnection.id })
      .from(mcpConnection)
      .where(
        or(
          and(
            eq(mcpConnection.status, "pending"),
            lt(mcpConnection.createdAt, sql`${at} - make_interval(mins => ${MCP_PENDING_MINUTES})`),
          ),
          and(
            eq(mcpConnection.status, "revoked"),
            lt(
              mcpConnection.revokedAt,
              sql`${at} - make_interval(days => ${MCP_REVOKED_RETENTION_DAYS})`,
            ),
          ),
        ),
      );
    const deleted = await deleteConnections(tx, stale.map(({ id }) => id));

    const live = tx
      .select({ id: sql<string>`${mcpConnection.id}::text` })
      .from(mcpConnection)
      .where(inArray(mcpConnection.status, ["pending", "active"]));
    await tx
      .delete(oauthRefreshToken)
      .where(
        or(
          lt(oauthRefreshToken.expiresAt, at),
          isNull(oauthRefreshToken.referenceId),
          notInArray(oauthRefreshToken.referenceId, live),
        ),
      );
    await tx
      .delete(oauthConsent)
      .where(or(isNull(oauthConsent.referenceId), notInArray(oauthConsent.referenceId, live)));
    await tx.delete(oauthClientAssertion).where(lt(oauthClientAssertion.expiresAt, at));
    await tx.delete(oauthClient).where(
      and(
        lt(oauthClient.createdAt, sql`${at} - interval '24 hours'`),
        sql`${oauthClient.clientId} !~* '^https?:'`,
        notInArray(
          oauthClient.clientId,
          tx.select({ clientId: mcpConnection.clientId }).from(mcpConnection),
        ),
      ),
    );

    return deleted;
  });
}
