---
description: API Hono em processo único, com contratos Zod
paths:
  - "src/api/**"
  - "src/lib/payments/**"
  - "src/server.ts"
  - "src/lib/schemas/**"
---

# API Hono: o que não quebrar

**Cadeia e autorização**
- Entrada só por `zValidator`, com o schema de `src/lib/schemas/`.
- Rota privada: `authRateLimit` + `requireAuth`, usuário em `c.get("user")`. De tenant soma `requireTenant` + `requirePermission`, `validId` e `handleTenantError`; recurso de outro tenant é 404. `auth.api.*` de organização leva `organizationId` explícito. Do portal: `authRateLimit` + `requirePortalAuth` e, com dado de tenant, `requirePortalTenant`, com o tenant de `c.get("customer")`, nunca da requisição.
- `/api/admin/*`: `requireAuth` + `requirePlatform()`; escrita soma `requirePlatform(["platform_owner"])` antes da validação (exceção: o atendimento, `PLATFORM_REPLY_ROLES`); tabela de tenant só em `withPlatformScope`.
- Ordem: `securityHeaders` → `csrfGuard` → `rateLimit` → auth → tenant/plataforma → permissão → `blockWhileImpersonating` → `zValidator`. Webhook fica antes do `csrfGuard` e se autentica sozinho.
- Origem nova na CSP: só na diretiva certa de `cspDirectives` (`security.ts`), nunca em `default-src`, com o motivo em `tech/26-seguranca.md`.
- Mutação sensível (dinheiro, propriedade, papéis, credenciais) usa `blockWhileImpersonating`. Excluir conta ou organização pede `confirmIdentity` (senha e, com 2FA, o código), `rateLimit` por usuário e `blockWhileImpersonating`.
- Rota pública que grava usa `rateLimit` (com `name` único) e `bodyLimit`.
- Etiquetas e campos da plataforma: escrita `ownerOnly` + `blockWhileImpersonating`; a anotação sobre a organização nunca sai em rota de tenant.
- Rota DELETE ou POST sem corpo é testada em `tests/db/tenant-http.test.ts` (`api.request()` não passa pelo `bodyLimit` do Node).

**Erros, log e saída**
- Erro interno vai para `logError`, nunca `console.error`; o cliente recebe mensagem genérica. Log só pelo logger ou `logError`; campo novo com dado pessoal entra em `REDACT_PATHS` ou nem é logado.
- **Nunca busque um endereço que veio do usuário** (SSRF): só identificadores conferidos por formato estrito, em host fixo, com redirecionamento à mão por lista de hosts, IP conferido (`isPublicIp`) e fixado, sem cookie nem cabeçalho do usuário, com prazo e teto de tamanho lido; nada do link em log.
- Segredo e SDK com segredo, só no servidor. E-mail só por `sendEmail` (enfileira). CORS, só em escopo controlado.

**Provedor, webhook e cobrança**
- Falar com o provedor vem antes da transação, nunca dentro. Erro dele chega como 502 genérico. Nenhuma resposta traz referência do provedor (só `/api/admin/plans*` devolve a do preço).
- Webhook confere a assinatura sobre o corpo cru, antes do JSON; o de pagamento só grava `payment_event` e enfileira.
- `/api/billing/*` segue aberta em `read_only`. Pagamento à mão só `platform_owner`, nunca em assinatura viva no provedor; editar assinatura exige `reason` e, com provedor, grava só o que ele aceitou.

**Limites e concorrência**
- Limite do plano confere e grava sob a mesma trava, a mais externa: `withinLimit` e `withinLimitRoom` (lote) gravam pela `tx`; `withinLimitNested` (`members`) e `createOrganizationWithinLimit` gravam pelo Better Auth, por outra conexão.
- `assertWithinLimit` e `assertChannelWithinLimit` só conferem (canais: sob `lockScopeType`, na transação da criação).
- Transação aberta que chama algo que pede outra conexão (`auth.api.*` que grava) passa por `nestedSection`, sem aninhar; não aumente o pool.
- Importação: lote em uma transação, sem chamar dentro dela `getDb()`, `withTenant`, `createTag` nem o Better Auth; sem nome, telefone ou e-mail em resposta, auditoria ou log; duplicada nunca atualiza.

Variáveis só por `getEnv()`. Detalhe e motivo: `docs/context/tech/06-hono-api.md`.
