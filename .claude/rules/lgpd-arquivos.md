---
description: LGPD, consentimento, textos legais, arquivos e observabilidade
paths:
  - "src/lib/{lgpd,legal,files,profile,storage,monitoring}/**"
  - "src/lib/logger.ts"
  - "src/lib/observability.ts"
  - "src/api/{lgpd,files}.ts"
  - "src/jobs/{lgpd,maintenance}.ts"
  - "src/db/schema/{lgpd,files}.ts"
  - "src/lib/tenant/team-customer-removal.ts"
---

# LGPD, arquivos e observabilidade

- Consentimento é `consent_log`; versão nova dos textos (`LEGAL_VERSIONS`) pede re-aceite (`consentRequired`). Nunca grave aceite em nome de quem não está na sessão ou não foi criado agora (no cadastro, o hook `withSignupConsent`); a sessão de suporte nunca aceita termos.
- Markdown dos textos legais vira dados, nunca HTML; controlador e encarregado são placeholders, troque antes de ir ao ar.
- Rotas de LGPD e de arquivos agem sobre os dados de quem está na sessão: o sujeito vem da sessão, nunca do corpo. Exclusão de conta ou organização pede senha e, com 2FA, o código (`confirmIdentity`), com `rateLimit` por usuário e `blockWhileImpersonating`.
- Token de confirmação da exclusão do portal: uso único, só em hash, consumido por POST; nenhum link da LGPD consome token em GET.
- Exportação (`lgpd.export`) e exclusão (`lgpd.delete`) são jobs idempotentes que recarregam o estado do banco; o link de download é assinado **e** exige a sessão do dono.
- Exclusão anonimiza, não apaga a linha: `invoice`, `audit_log` e `consent_log` ficam sem apontar para ninguém. Tudo em transação com `withPlatformScope("lgpd")`.
- Último owner de organização ativa ou suspensa não exclui a conta; a organização tem carência de 30 dias e `DELETE /api/tenant` encerra a cobrança no provedor antes de agendar.
- Excluir a conta da equipe também apaga as fichas de cliente ligadas a ela (`customer.user_id`, D-11) e remover o membro apaga a da organização: só o que está ligado à ficha, e só os contatos do telefone confirmado da pessoa, na ligação automática ou à mão. Excluir a conta do portal apaga os `claim` dela. Diálogo e `GET /api/me/deletion` avisam com a contagem.
- Arquivos passam pelo `StorageProvider` (`getStorage()`), com chave aleatória e confinada; upload só com MIME da lista, `bodyLimit` e `assertStorageAvailable`; download sempre como anexo. Exceção, a foto de perfil da equipe (`profile/avatar.ts`): `file` `user_avatar` com `tenant_id` nulo (nunca aceite com `tenant_id`), tipo pela assinatura (PNG, JPEG, WebP; nunca SVG), teto `AVATAR_MAX_KB`, `inline` só por `GET /api/avatars/:userId` a quem divide organização com a pessoa ou é da plataforma; nunca procure a foto por `user.image`. A anonimização a apaga e a exportação a inclui.
- Retenção vive em `maintenance.ts` (a das mensagens, em `src/lib/inbox/retention.ts`), em `docs/context/lgpd.md` e na seção 6 de `legal/privacidade.md`: mude juntos.
- Nenhum dado pessoal em log: pino com `redact`, `logError` sem a mensagem de erro do Drizzle; campo novo com dado pessoal entra em `REDACT_PATHS` ou nem é logado. Sentry (`monitoring/sentry/`) é removível.
- Teste que lê `deletion_request` ou `data_export` com `bizu_owner` usa o bypass do RLS; teste que enfileira registra as filas antes.

Detalhe e motivo: `docs/context/tech/27-lgpd-arquivos.md` e `docs/context/lgpd.md`.
