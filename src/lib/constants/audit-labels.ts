/** Texto das ações de `audit_log`. Ação sem rótulo aparece com o nome técnico. */
const AUDIT_LABELS: Record<string, string> = {
  "auth.signed_up": "Conta criada",
  "auth.email_verified": "E-mail confirmado",
  "auth.email_changed": "E-mail trocado",
  "auth.password_reset": "Senha redefinida",
  "auth.2fa_enabled": "2FA ativado",
  "auth.2fa_disabled": "2FA desativado",
  "auth.session_revoked": "Sessão encerrada",
  "auth.consent_accepted": "Termos aceitos",
  "lgpd.export_requested": "Exportação de dados pedida",
  "lgpd.deletion_requested": "Exclusão de dados agendada",
  "lgpd.deletion_canceled": "Exclusão de dados cancelada",
  "lgpd.deletion_executed": "Exclusão de dados executada",
  "tenant.created": "Organização criada",
  "tenant.updated": "Organização alterada",
  "tenant.security_updated": "Regra de 2FA alterada",
  "support.grant_created": "Acesso do suporte liberado",
  "support.grant_revoked": "Acesso do suporte revogado",
  "member.invited": "Convite enviado",
  "member.invitation_canceled": "Convite cancelado",
  "member.joined": "Membro entrou",
  "member.role_changed": "Papel alterado",
  "member.removed": "Membro removido",
  "role.created": "Papel criado",
  "role.updated": "Papel alterado",
  "role.deleted": "Papel excluído",
  "file.uploaded": "Arquivo enviado",
  "file.deleted": "Arquivo excluído",
  "customer.created": "Cliente criado",
  "customer.imported": "Clientes importados de uma planilha",
  "customer.updated": "Cliente alterado",
  "customer.deleted": "Cliente excluído",
  "customer.invited": "Cliente convidado ao portal",
  "customer.team_linked": "Ficha de cliente ligada a uma pessoa da equipe",
  "customer.team_unlinked": "Ligação da ficha de cliente com a pessoa da equipe desfeita",
  "customer.deleted_by_phone_claim": "Ficha de cliente apagada: o dono do número confirmou outro cadastro",
  "phone.claim_requested": "Autocadastro com número de outra ficha: link enviado ao número",
  "phone.verified": "Telefone confirmado",
  "phone.unverified": "Telefone voltou a pendente",
  "billing.checkout_started": "Pagamento iniciado",
  "billing.subscription_changed": "Assinatura alterada",
  "billing.profile_updated": "Dados de cobrança alterados",
  "platform.impersonation_requested": "Suporte pediu acesso",
  "platform.impersonation_started": "Suporte entrou",
  "platform.impersonation_stopped": "Suporte saiu",
  "platform.impersonation_blocked_action": "Ação do suporte bloqueada",
  // admin-crud C
  "admin.tenant_deletion_requested": "Exclusão da organização pedida pela plataforma",
  "admin.tenant_deletion_executed": "Organização excluída pela plataforma",
  "admin.tenant_deletion_canceled": "Exclusão da organização cancelada pela plataforma",
  "admin.user_deletion_requested": "Exclusão de usuário pedida pela plataforma",
  "admin.user_deletion_executed": "Usuário excluído pela plataforma",
  "admin.user_deletion_canceled": "Exclusão de usuário cancelada pela plataforma",
  "admin.user_updated": "Usuário alterado pela plataforma",
  "admin.user_sessions_revoked": "Sessões do usuário encerradas pela plataforma",
  "admin.portal_user_deletion_requested": "Exclusão de cliente do portal pedida pela plataforma",
  "admin.portal_user_deletion_executed": "Cliente do portal excluído pela plataforma",
  "admin.portal_user_deletion_canceled": "Exclusão de cliente do portal cancelada pela plataforma",
  "admin.portal_user_updated": "Cliente do portal alterado pela plataforma",
  "agent.created": "Agente criado",
  "agent.published": "Agente publicado",
  "agent.archived": "Agente arquivado",
  "agent.restored": "Agente restaurado",
  "agent.deleted": "Agente excluído",
  "agent.setting_updated": "Configuração dos agentes alterada",
  "knowledge.base_created": "Base de conhecimento criada",
  "knowledge.base_updated": "Base de conhecimento alterada",
  "knowledge.base_deleted": "Base de conhecimento excluída",
  "knowledge.document_added": "Documento enviado à base de conhecimento",
  "knowledge.document_deleted": "Documento excluído da base de conhecimento",
  "knowledge.document_retried": "Preparação de documento repetida",
  "knowledge.pii_confirmed": "Documento com dado pessoal liberado para respostas a clientes",
  "knowledge.reindex_started": "Troca do modelo de vetores de uma base iniciada",
  "knowledge.reindex_cancelled": "Troca do modelo de vetores cancelada",
  "knowledge.reindex_failed": "Troca do modelo de vetores desfeita por falha",
  "knowledge.reindexed": "Modelo de vetores de uma base trocado",
  "ai.platform_setting_updated": "Assistente da administração ligado ou desligado",
  "ai.terms_accepted": "Termo do assistente de IA aceito",
  "mcp.setting_updated": "Configuração dos assistentes alterada",
  "mcp.platform_setting_updated": "Conexão da plataforma ligada ou desligada",
  "mcp.terms_accepted": "Termo de conexão de assistentes aceito",
  "mcp.connection_authorized": "Assistente conectado",
  "mcp.connection_revoked": "Conexão de assistente revogada",
  "tool.write_executed": "Alteração feita por um assistente",
  "tool.approval_decided": "Pedido de exclusão de um assistente decidido",
};

export function auditActionLabel(action: string) {
  return AUDIT_LABELS[action] ?? action;
}

/** Por onde a ação foi feita, quando não foi a pessoa na tela. */
const AUDIT_VIA_LABELS: Record<string, string> = {
  mcp: "via assistente",
  assistant: "via assistente",
  agent: "via agente",
};

export function auditViaLabel(via: string, app?: string | null) {
  const label = AUDIT_VIA_LABELS[via] ?? via;
  return app ? `${label} · ${app}` : label;
}

/** Valor do filtro de origem da tela (`mcp` ou `app:<nome>`) como parâmetros da API. */
export function auditOriginParams(origin: string): { via?: string; app?: string } {
  if (!origin) return {};
  return origin.startsWith("app:") ? { via: "mcp", app: origin.slice(4) } : { via: origin };
}

/** Grupos do filtro: a API busca pelo prefixo de `action`. */
export const AUDIT_ACTION_GROUPS = [
  { value: "auth.", label: "Conta" },
  { value: "tenant.", label: "Organização" },
  { value: "member.", label: "Equipe" },
  { value: "role.", label: "Papéis" },
  { value: "customer.", label: "Clientes" },
  { value: "billing.", label: "Cobrança" },
  { value: "support.", label: "Consentimento" },
  { value: "platform.", label: "Suporte" },
  { value: "admin.", label: "Administração" },
  { value: "agent.", label: "Agentes" },
  { value: "knowledge.", label: "Base de conhecimento" },
  { value: "mcp.", label: "Assistentes" },
];
