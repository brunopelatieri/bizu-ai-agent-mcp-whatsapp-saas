import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { logError } from "@/api/log";
import { auditLog } from "@/db/schema";
import type { AuditActorType } from "@/db/schema/audit";
import { type Tx, withPlatformScope, withTenant } from "@/db/rls";
import { currentPrincipal, type PrincipalVia } from "@/lib/auth/principal";
import { getEnv } from "@/lib/env";

export type AuditAction =
  | "auth.signed_up"
  | "auth.email_verified"
  | "auth.email_changed"
  | "auth.password_reset"
  // Só hashes em `metadata`: o e-mail bloqueado pode nem ter conta (`actor_id` nulo).
  | "auth.login_locked"
  | "auth.2fa_enabled"
  | "auth.2fa_disabled"
  | "auth.session_revoked"
  | "auth.consent_accepted"
  | "lgpd.export_requested"
  | "lgpd.deletion_requested"
  | "lgpd.deletion_canceled"
  | "lgpd.deletion_executed"
  | "tenant.created"
  | "tenant.updated"
  | "tenant.security_updated"
  | "support.grant_created"
  | "support.grant_revoked"
  | "member.invited"
  | "member.invitation_canceled"
  | "member.joined"
  | "member.role_changed"
  | "member.removed"
  | "role.created"
  | "role.updated"
  | "role.deleted"
  | "file.uploaded"
  | "file.deleted"
  | "customer.created"
  // Um lote da importação de planilha (bloco I): só contagens em `metadata`, nunca dado de cliente.
  | "customer.imported"
  | "customer.updated"
  | "customer.deleted"
  | "customer.invited"
  // A ficha de cliente ligada à pessoa da equipe (`customer.user_id`); `metadata.userId`.
  | "customer.team_linked"
  // A equipe desfez a ligação (`DELETE /api/customers/:id/team-link`); `metadata.userId`.
  | "customer.team_unlinked"
  // Autocadastro do portal com o número de outra ficha, confirmado pelo link (D-1): a ficha antiga
  // (alvo) saiu; `metadata { newCustomerId, phoneHint }` (só os 4 últimos dígitos).
  | "customer.deleted_by_phone_claim"
  // Telefone de um cadastro confirmado (link ou liberação manual). Só `via` e contagens.
  | "phone.verified"
  // A conta perdeu a confirmação: outra provou a posse do mesmo número (`metadata.reason`).
  | "phone.unverified"
  // Troca de número pedida e desistida (`metadata.responsible`). O número nunca vai para cá.
  | "phone.change_requested"
  | "phone.change_canceled"
  // Autocadastro do portal com o número de outra ficha: o `claim` foi aberto (alvo: a ficha que nasceria).
  | "phone.claim_requested"
  // Perfil da própria conta da equipe (bloco F): o nome (`metadata.name`) e a foto.
  | "user.profile_updated"
  | "user.avatar_updated"
  | "user.avatar_removed"
  | "portal.signed_up"
  | "portal.profile_updated"
  | "portal.password_set"
  | "billing.trial_expired"
  | "billing.checkout_started"
  | "billing.subscription_changed"
  | "billing.plan_change_requested"
  | "billing.profile_updated"
  | "billing.invoice_refunded"
  | "billing.chargeback_opened"
  | "admin.tenant_suspended"
  | "admin.tenant_unsuspended"
  | "admin.tenant_plan_changed"
  | "admin.plan_created"
  | "admin.plan_updated"
  | "admin.settings_updated"
  | "admin.user_banned"
  | "admin.user_unbanned"
  | "admin.subscription_canceled"
  | "admin.subscription_synced"
  | "admin.manual_payment_recorded"
  | "admin.manual_payment_missed"
  // admin-crud B
  | "admin.subscription_updated"
  | "admin.webhook_reprocessed"
  | "admin.channel_event_reprocessed"
  | "admin.portal_sessions_revoked"
  // admin-crud A
  | "admin.plan_deleted"
  | "admin.plan_price_updated"
  | "admin.plan_price_deleted"
  | "admin.tenant_updated"
  // admin-crud C: exclusões e edição de pessoas pelo /admin.
  | "admin.tenant_deletion_requested"
  | "admin.tenant_deletion_executed"
  | "admin.tenant_deletion_canceled"
  | "admin.user_deletion_requested"
  | "admin.user_deletion_executed"
  | "admin.user_deletion_canceled"
  | "admin.user_updated"
  | "admin.user_sessions_revoked"
  | "admin.portal_user_deletion_requested"
  | "admin.portal_user_deletion_executed"
  | "admin.portal_user_deletion_canceled"
  | "admin.portal_user_updated"
  // whatsapp-canais
  | "channel.created"
  | "channel.updated"
  | "channel.connected"
  | "channel.disconnected"
  | "channel.disabled"
  | "channel.deleted"
  | "channel.default_changed"
  | "channel.webhook_rotated"
  | "tag.created"
  | "tag.updated"
  | "tag.deleted"
  | "custom_field.created"
  | "custom_field.updated"
  | "custom_field.archived"
  | "custom_field.deleted"
  // crm-cadastro A4: catálogo e anotação da plataforma sobre organizações (`actor_type = platform`,
  // sem `tenant_id`: o owner nunca vê). Só ids e `key` em `metadata`.
  | "admin.tag_created"
  | "admin.tag_updated"
  | "admin.tag_deleted"
  | "admin.custom_field_created"
  | "admin.custom_field_updated"
  | "admin.custom_field_archived"
  | "admin.custom_field_deleted"
  | "admin.tenant_profile_updated"
  // retenção de mensagens (bloco R): sem `tenant_id`, só o tipo de canal e os três números.
  | "admin.retention_policy_updated"
  // catálogo de modelos de IA (AC1): sem `tenant_id`; só o id do provedor e dois booleanos.
  | "ai.model_created"
  | "ai.model_updated"
  | "ai.model_deleted"
  // assistente de chat (AC2): nomes dos campos mudados, estados e a versão do termo; nunca o texto.
  | "ai.setting_updated"
  | "ai.terms_accepted"
  // O assistente da administração (AC6): sem `tenant_id`, só o estado.
  | "ai.platform_setting_updated"
  // Chave própria da organização: `metadata` só com o provedor, nunca a chave nem parte dela.
  | "ai.key_saved"
  | "ai.key_removed"
  | "ai.key_invalidated"
  // caixa-de-entrada (C2): só ids e enums em `metadata`, nunca texto, nome ou telefone.
  | "inbox.conversation_claimed"
  | "inbox.conversation_assigned"
  | "inbox.conversation_released"
  | "inbox.conversation_closed"
  | "inbox.conversation_reopened"
  | "inbox.contact_linked"
  | "inbox.contact_saved_as_customer"
  // X2: a conversa seguiu por outro número; só ids em `metadata`, nunca o texto enviado.
  | "inbox.conversation_continued"
  // retenção R3a: a estrela da mensagem; só ids em `metadata`, nunca o texto.
  | "inbox.message_favorited"
  | "inbox.message_unfavorited"
  | "platform.impersonation_requested"
  | "platform.impersonation_started"
  | "platform.impersonation_stopped"
  | "platform.impersonation_blocked_action"
  // Agentes (`docs/specs/agentes/spec-agente.md`): só ids e enums em `metadata`. Salvar rascunho
  // não é auditado.
  | "agent.created"
  | "agent.published"
  | "agent.archived"
  | "agent.restored"
  | "agent.deleted"
  | "agent.setting_updated"
  // Base de conhecimento. `metadata` só com contagens: nunca título nem conteúdo.
  | "knowledge.base_created"
  | "knowledge.base_updated"
  | "knowledge.base_deleted"
  | "knowledge.document_added"
  | "knowledge.document_deleted"
  | "knowledge.document_retried"
  | "knowledge.pii_confirmed"
  | "knowledge.reindex_started"
  | "knowledge.reindex_cancelled"
  | "knowledge.reindex_failed"
  | "knowledge.reindexed"
  // Assistentes pelo MCP. O alvo é a conexão; `metadata` só com ids e enums, nunca token nem nome.
  | "mcp.setting_updated"
  | "mcp.platform_setting_updated"
  | "mcp.terms_accepted"
  | "mcp.connection_authorized"
  | "mcp.connection_revoked"
  // Ferramenta de assistente que escreveu por uma rota que não audita (`src/lib/tools/registry.ts`):
  // `metadata` só com o nome da ferramenta, a origem e a contagem.
  | "tool.write_executed"
  // O clique da pessoa em um pedido de exclusão: o alvo é o registro; `metadata` só com ids e enums.
  | "tool.approval_decided";

export type AuditEntry = {
  actor: { type?: AuditActorType; id: string | null };
  /** Padrão: quem personifica nesta requisição (`withImpersonator`). */
  impersonatorId?: string;
  /** Sem tenant, o evento só aparece com `withPlatformScope`. */
  tenantId?: string | null;
  target?: { type: string; id: string };
  /** Só ids e enums: nunca e-mail, nome ou texto livre. */
  metadata?: Record<string, string | number | boolean | null>;
  ip?: string | null;
  /**
   * Só para o que um assistente fez e é gravado **fora** de `runAs` (o `tool.write_executed`).
   * Dentro dele o principal vence: nenhuma rota escolhe a própria origem.
   */
  origin?: { via: PrincipalVia; viaId: string };
};

/** O IP nunca é gravado em claro. Sem `AUDIT_SALT`, o hash seria reversível por tabela. */
export function hashIp(ip: string) {
  return createHash("sha256")
    .update(ip + getEnv().AUDIT_SALT)
    .digest("hex");
}

const impersonator = new AsyncLocalStorage<string>();

/**
 * `requireAuth` envolve a requisição personificada: tudo o que for auditado nela leva
 * `impersonator_id` (auditoria dupla), sem cada rota precisar lembrar disso.
 */
export function withImpersonator<T>(id: string, fn: () => Promise<T>) {
  return impersonator.run(id, fn);
}

const auditOrigin = new AsyncLocalStorage<{ via: PrincipalVia; viaId: string }>();

/**
 * O que a pessoa executa ao aprovar um pedido de assistente: a rota roda com a sessão dela, sem
 * principal, e a linha ainda diz quem pediu. Só a auditoria lê; nunca autentica nem autoriza.
 */
export function withAuditOrigin<T>(origin: { via: PrincipalVia; viaId: string }, fn: () => Promise<T>) {
  return auditOrigin.run(origin, fn);
}

const rowCount = new AsyncLocalStorage<{ rows: number }>();

/** Quantas linhas de auditoria `fn` gravou, em qualquer rota que chamou. Não lança por ela. */
export async function countAuditRows<T>(fn: () => Promise<T>) {
  const count = { rows: 0 };
  const [result] = await rowCount.run(count, () => Promise.allSettled([fn()]));
  return { result, rows: count.rows };
}

function toRow(action: AuditAction, entry: AuditEntry) {
  const ip = entry.ip && entry.ip !== "unknown" ? entry.ip : null;
  // Lido do principal, sem a rota precisar lembrar; a entrada só vale onde não há principal.
  const origin = currentPrincipal() ?? entry.origin ?? auditOrigin.getStore();

  return {
    tenantId: entry.tenantId ?? null,
    actorType: entry.actor.type ?? ("user" as const),
    actorId: entry.actor.id,
    impersonatorId: entry.impersonatorId ?? impersonator.getStore(),
    via: origin?.via,
    viaId: origin?.viaId,
    action,
    targetType: entry.target?.type,
    targetId: entry.target?.id,
    metadata: entry.metadata ?? {},
    ipHash: ip ? hashIp(ip) : null,
  };
}

/**
 * Grava na transação de quem chama: se a auditoria falhar, a mudança volta junto. Use
 * quando a ação acontece dentro de `withTenant`.
 */
export async function auditInTransaction(
  tx: Tx,
  action: AuditAction,
  entry: AuditEntry,
) {
  await tx.insert(auditLog).values(toRow(action, entry));
  const count = rowCount.getStore();
  if (count) count.rows += 1;
}

/**
 * Para ações já concluídas por outra transação, como as do Better Auth. A falha vai
 * para o log e não desfaz nem esconde o que já aconteceu.
 */
export async function audit(action: AuditAction, entry: AuditEntry) {
  const write = (tx: Tx) => auditInTransaction(tx, action, entry);

  try {
    await (entry.tenantId
      ? withTenant(entry.tenantId, write)
      : withPlatformScope("auditoria sem tenant", write));
  } catch (error) {
    logError("Falha ao gravar auditoria", error);
  }
}
