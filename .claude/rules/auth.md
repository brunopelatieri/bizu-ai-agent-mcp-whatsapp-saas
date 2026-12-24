---
description: Autenticação com Better Auth, sessão em cookie e falha fechada
paths:
  - "src/api/{auth,auth-ext,login-throttle,verification-guard,impersonation,sessions}.ts"
  - "src/api/{portal,portal-auth,profile}.ts"
  - "src/lib/{auth,portal}/**"
  - "src/lib/schemas/{auth,profile}.ts"
  - "src/db/schema/{auth,portal-auth}.ts"
  - "src/lib/email/templates/auth/**"
  - "src/providers/auth-provider.tsx"
  - "src/{components,routes}/auth/**"
  - "src/pages/{login,signup,two-factor,verify-email,forgot-password,reset-password}-page.tsx"
---

# Autenticação: o que não quebrar

**Instâncias e rotas**
- `getAuth()` (`lib/auth/server.ts`) é plataforma e equipe; `getPortalAuth()` (`portal.ts`) é clientes e leads, com segredo derivado, cookie `bizu_portal` e tabelas `portal_*`: um cookie nunca vale pelo outro. Do portal, por HTTP só o login por senha e `PORTAL_AUTH_PATHS`.
- Rota privada usa `requireAuth` (sessão no banco); de plataforma, também `requirePlatform`. Exige e-mail verificado só com `EMAIL_VERIFICATION_REQUIRED=true` e telefone que vale com `PHONE_VERIFICATION_REQUIRED=true` (403 `PHONE_UNVERIFIED`, rule `telefone`); rota que serve dado privado fora dele aplica os mesmos portões (como `/api/auth/admin/*`). Nunca abra o gate para contornar falha: 503, não acesso.
- `disabledPaths` fecha reenvio, reset, personificação, sessões (`/list-sessions`, `/revoke-*`), `send-otp`/`verify-otp` do 2FA, escrita do plugin admin e `/update-user`: use `auth.api.*` atrás das rotas próprias (nome e foto, só `PATCH /api/me` e `/api/me/avatar`, com auditoria e bloqueio na personificação). `/api/auth/organization/*` responde 404.
- Rota nova em `/api/auth/*` confere `Origin`, não passa `c.req.raw` a `new Request()` e tem teste em `tests/db/auth-http.test.ts`.

**Não revelar nem consumir**
- Cadastro nunca abre sessão (`autoSignIn: false`). O que depende de provar o e-mail (como listar os convites do próprio e-mail) exige `emailVerified`, com a verificação ligada ou não.
- `/api/auth/verify-email` (atrás do `verificationGuard`) e `magic-link/verify` do portal só por POST.
- Token de verificação de telefone (a rota do portal fica em `api/portal.ts`): só hash, uso único, POST **autenticado**, token no corpo e cadastro tirado da sessão; nunca rota pública nem token no caminho. O que uma organização confirma vale só nela (rule `telefone`).
- Cadastro, reenvio, reset e troca de e-mail: mesmo status, corpo e cabeçalhos, exista ou não o e-mail; o que depende disso roda em `runInBackground`.
- Login de conta não verificada responde o 401 de senha errada, byte a byte (`hideUnverified`): a tela não depende de `EMAIL_NOT_VERIFIED`.

**Senha e tentativas**
- Senha nova segue `password-policy.ts` e é gravada com `normalizePassword`; o login nunca cobra complexidade. Hash gravado fora do Better Auth normaliza e valida antes.
- Toda rota que confira senha para abrir sessão passa por `throttledSignIn`: tentativa reservada antes de conferir, e-mail só em HMAC, 429 igual com e sem conta.
- `sign-in/email` só aceita JSON (`signInRequestSchema`) e o Better Auth recebe o JSON validado, nunca o corpo cru.

**Sessão**
- Personificação só por `/api/admin/impersonate` e `/stop-impersonating`, com consentimento; em `/api/auth/*`, só `get-session` e `sign-out`. Mutação sensível nova usa `blockWhileImpersonating` e entra no `it.each` de `tests/db/impersonation.test.ts`. Prazo é `impersonation_expires_at`, nunca `expires_at`; guarda decide por `resolveSession`, nunca `getSessionCookie`.
- Sem 2FA: papel de plataforma em produção, 403 `PLATFORM_2FA_REQUIRED`; com `require_2fa`, 403 `TENANT_2FA_REQUIRED`. Trocar `BETTER_AUTH_SECRET` invalida os 2FA.
- Nunca confie em `X-Forwarded-For`: o IP vem de `clientKey` (`TRUSTED_PROXY_HOPS`).

**Hooks e interface**
- O cadastro exige telefone válido (hook `user.create.before`, nas duas instâncias) e grava o aceite (`withSignupConsent`; sessão de suporte nunca aceita). Hook só enfileira verificação por `lib/phone/dispatch.ts`, nunca importa canal.
- Interface usa `AuthUser`, sem tipos do Better Auth. Link de e-mail usa `appLink`; template de `templates/auth/` exporta `previewInput`.

Detalhe e motivo: `docs/context/tech/08-auth.md`, `25-portal-clientes.md` e `26-seguranca.md`.
