---
description: Áreas autenticadas client-only em /app, /admin e /portal
paths:
  - "src/pages/{dashboard,onboarding,team,profile,subscription,invoices,checkout-return}-page.tsx"
  - "src/pages/customer*-page.tsx"
  - "src/pages/{admin,portal}/**"
  - "src/routes/app*.tsx"
  - "src/routes/{admin,portal}/**"
  - "src/components/{app,admin,portal,privacy,profile,legal}/**"
  - "src/providers/portal-auth-provider.tsx"
  - "src/lib/constants/{app,admin,portal}-nav.ts"
  - "src/lib/constants/permission-labels.ts"
  - "src/lib/api/**"
---

# Áreas autenticadas client-only: o que não quebrar

**Todas as áreas**
- Nenhum dado do usuário é serializado no HTML inicial; dados sempre pela API (`apiFetch`, TanStack Query).
- Esconder por permissão (`<Can>`, `useCan()`) é conveniência; quem decide é a API.
- Tenant, tenants e permissões vêm de `useAuth()` (`GET /api/me`); nada na URL identifica o tenant.
- `tenantRequires2fa` e `platformRequires2fa` só levam à tela de ativar. Na personificação o `ImpersonationBanner` fica fixo, `signOut()` encerra só ela e o perfil não é editável.
- Pagamento confirmado é o que o banco diz: o retorno do checkout consulta o estado local e ignora a query string. Link do provedor só vira `href` se for `https` (`safeUrl`).
- Layout responsivo: sidebar colapsável no desktop, `Sheet` no mobile.

**Portal**
- Layout e sessão próprios (`PortalLayout`, `usePortalAuth()`), sem nada de `/app`; tenant ativo de `GET /api/portal/me`, `org` na URL só no login. Nenhuma tela consome token em GET.

**Admin**
- Mesmo shell de `/app`, com `useAdminQuery`/`useAdminMutation`, sem `loader`; escrita só de `platform_owner`. Exclusão pelo `delete-dialog.tsx` (`confirm` conferido no servidor); `platform_owner` nunca é editado nem excluído pela tela.
- Retenção de mensagens: a tela só consome `/api/admin/retention/*`, nunca apaga nem recalcula a precedência (mostra `effective` e `sources`; o estado vem de `enabled`); herdar (`null`), sem limite (`0`) e valor são opções distintas; a prévia usa a política gravada; apertar o limite com a retenção ligada pede confirmação, que não sai. Só `platform_owner` vê o formulário.

**Telas do tenant**
- Telefone: fila de liberação sob `<Can resource="phone" action="confirm">` (em `/admin/usuarios`, só o proprietário), dizendo que liberar não prova a posse; troca só por `PhoneChangeSection`; a tela nunca reconstitui o número (rule `telefone`).
- Importação: o arquivo é lido no navegador e só as linhas vão à API, validadas por `prepareRow`; lotes em sequência; o link do Google Planilhas vira `File` no mesmo importador, nunca um segundo; as linhas recusadas ficam visíveis após o resultado; diálogo com tabela larga usa `grid-cols-[minmax(0,1fr)]`.
- Perfil (`/app/perfil` e `/admin/perfil`): o mesmo componente; foto recortada em 256 px no navegador; `UserAvatar` com iniciais como reserva.
- Privacidade (`/app` e `/portal/conta`): `components/privacy/` e `ConsentGate`/`ConsentDialog`.

Detalhe e motivo: `docs/context/tech/11-dashboard.md` e `22-admin.md`.
