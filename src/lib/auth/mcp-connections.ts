import { and, eq, inArray, type SQL } from "drizzle-orm";
import { type Tx, withPlatformScope } from "@/db/rls";
import {
  mcpConnection,
  oauthConsent,
  oauthRefreshToken,
  toolApproval,
  toolConfirmation,
} from "@/db/schema";
import type { AuditActorType } from "@/db/schema/audit";
import type { McpRevokeReason } from "@/db/schema/mcp";
import { auditInTransaction } from "@/lib/audit";

/**
 * Revogação das conexões de assistentes. É do **núcleo**, não do módulo `src/lib/mcp/`: trocar a senha
 * ou sair da organização derruba as conexões também com `MCP_ENABLED` desligado ou a pasta apagada.
 * Senão, religar o módulo devolveria acesso a quem já o tinha perdido.
 */

export type ConnectionFilter = {
  id?: string;
  userId?: string;
  tenantId?: string;
  clientId?: string;
  /** `platform`: as conexões da plataforma, que não têm organização. */
  scope?: "tenant" | "platform";
};

export type Revocation = {
  reason: McpRevokeReason;
  /** Quem revogou. Nulo: o sistema ou o próprio aplicativo. */
  by?: string | null;
  /** `platform` quando é a equipe da plataforma. Padrão: `user`. */
  actorType?: AuditActorType;
  ip?: string | null;
};

function conditions({ id, userId, tenantId, clientId, scope }: ConnectionFilter): SQL[] {
  const all = [
    id !== undefined && eq(mcpConnection.id, id),
    userId !== undefined && eq(mcpConnection.userId, userId),
    tenantId !== undefined && eq(mcpConnection.tenantId, tenantId),
    clientId !== undefined && eq(mcpConnection.clientId, clientId),
    scope !== undefined && eq(mcpConnection.scope, scope),
  ].filter((condition) => condition !== false);

  // Filtro vazio revogaria todo mundo: é erro de quem chama.
  if (all.length === 0) throw new Error("Revogação de conexões sem filtro.");
  return all;
}

/**
 * Revoga na transação de quem chama (de tenant ou de plataforma): marca a conexão, **apaga** o refresh e
 * o consentimento e audita. O token de acesso cai na chamada seguinte, porque a conexão é relida a cada
 * pedido. Apagar, nunca marcar: um refresh marcado e reapresentado faz a biblioteca derrubar o par
 * aplicativo + pessoa em todas as organizações. Devolve quantas revogou.
 */
export async function revokeConnectionsInTransaction(
  tx: Tx,
  filter: ConnectionFilter,
  { reason, by = null, actorType = "user", ip }: Revocation,
  statuses: readonly ("pending" | "active")[] = ["pending", "active"],
) {
  const revoked = await tx
    .update(mcpConnection)
    .set({ status: "revoked", revokedAt: new Date(), revokedBy: by, revokedReason: reason })
    .where(and(...conditions(filter), inArray(mcpConnection.status, [...statuses])))
    .returning({ id: mcpConnection.id, tenantId: mcpConnection.tenantId });
  if (revoked.length === 0) return 0;

  const ids = revoked.map(({ id }) => id);
  await tx.delete(oauthRefreshToken).where(inArray(oauthRefreshToken.referenceId, ids));
  await tx.delete(oauthConsent).where(inArray(oauthConsent.referenceId, ids));
  // As confirmações e os pedidos de exclusão abertos por ela não servem a mais ninguém.
  await tx
    .delete(toolConfirmation)
    .where(and(eq(toolConfirmation.via, "mcp"), inArray(toolConfirmation.viaId, ids)));
  await tx
    .delete(toolApproval)
    .where(and(eq(toolApproval.via, "mcp"), inArray(toolApproval.viaId, ids)));

  for (const { id, tenantId } of revoked) {
    await auditInTransaction(tx, "mcp.connection_revoked", {
      // Na conexão da plataforma quem age é sempre a plataforma, também sobre a própria conexão.
      actor: by ? { type: tenantId ? actorType : "platform", id: by } : { type: "system", id: null },
      tenantId,
      target: { type: "mcp_connection", id },
      metadata: { reason },
      ip,
    });
  }

  return revoked.length;
}

/** O mesmo, em transação própria que atravessa organizações. */
export const revokeConnections = (filter: ConnectionFilter, revocation: Revocation) =>
  withPlatformScope(`mcp.revoke.${revocation.reason}`, (tx) =>
    revokeConnectionsInTransaction(tx, filter, revocation),
  );
