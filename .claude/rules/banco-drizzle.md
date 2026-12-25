---
description: Schema, migrations e queries com Drizzle no Postgres próprio
paths:
  - "src/db/**"
  - "drizzle/**"
  - "drizzle.config.ts"
---

# Schema, migrations e queries com Drizzle: o que não quebrar

**Isolamento**
- Toda tabela com `tenant_id` tem `.enableRLS()`, `tenantPolicy()` e `FORCE ROW LEVEL SECURITY` em migration customizada (`tests/db/rls.test.ts`).
- Query de tenant roda em `withTenant(tenantId, fn)`; jobs e `/api/admin/*`, em `withPlatformScope(reason, fn)`. Fora disso, `bizu_app` lê vazio.
- Tabela de tenant e plataforma: `tenant_id` anulável e `scopedPolicy()`, serviço com `Scope` e `withScope`, `tenant_id` de `scopeTenantId(scope)`, nunca do corpo. Só da plataforma: `platformOnlyPolicy()`; o dado dela se lê com `withPlatformData`, não com `withPlatformScope`.
- Rota de tenant não importa `@/db`: passa por `src/lib/tenant/`.
- `plan`, `plan_price` e `platform_setting` não têm RLS; só `/api/admin/*` as edita. `payment_event` só se lê com `withPlatformScope`.

**Schema e scripts**
- Tabela nova em `src/db/schema/<domínio>.ts`, reexportada em `schema.ts`.
- Com uma tabela só no `from`, o Drizzle tira o prefixo das colunas em `sql` no `select`: em subconsulta correlacionada, escreva `"tabela"."coluna"`.
- O schema `pgboss` não é do Drizzle: a migration só o cria e dá acesso ao `bizu_app`.
- Migration roda fora do container da aplicação; `drizzle-kit` só pelos scripts `db:*`.
- `db:seed` usa a conexão de runtime, é idempotente, recusa produção sem `SEED_ALLOW_PRODUCTION=1` e nunca promove e-mail não confirmado.

**Dados**
- Segredo de tenant só entra cifrado (`encryptSecret`, por `lib/tenant/credentials.ts`) e o texto claro nunca sai em resposta.
- `subscription.status` só muda por `transition()` + `applyDecision()`, com a linha travada (exceção: `changeTenantPlan`).
- Telefone em `customer`, `user` e `portal_user` é obrigatório e `phone_key` (sem o 9º dígito) é único por tenant no cliente (`CHECK`; só a linha anonimizada fica sem; nas contas, `phone_verified_via` é só `whatsapp` ou `manual`). Nunca grave só `phone` (`phoneValues`); quem grava ou troca `phone_key` grava o estado de verificação, e troca é por pedido, nunca direto (rule `telefone`). Nas contas (`user`, sem índice único), a unicidade é por grupo e só entre confirmados (`uniqueness.ts`, com `lockPhoneKey`).
- Etiqueta é `tag`/`customer_tag` (`lib/crm/tags.ts`), nunca texto no cliente. Campo adicional: valor em `customer.custom_fields` pelo **id**, gravado por `customFieldsMergeSql`, validado por `buildCustomFieldsSchema`, nunca em log nem `metadata`.
- `organization_tag` e `organization_profile` são anotação da plataforma (`platformOnlyPolicy()` + `FORCE`): só `withPlatformData` e `/api/admin/*`; nenhuma rota de tenant, `/api/me`, `/api/tenant`, exportação nem auditoria do tenant as devolve. Auditoria `admin.*` vai **sem `tenant_id`**.
- `consent_log` não tem tenant; `deletion_request` e `data_export`, linha sem tenant só com `withPlatformScope`, um pedido pendente por assunto; `file` usa `scopedPolicy()` (nulo é mídia da plataforma).
- `conversation.channel_id` é imutável (gatilho) e `restrict`; conversas só são consultadas por `lib/inbox/`.
- Dado pessoal novo entra, no mesmo trabalho, na exportação (`lib/lgpd/export.ts`), na anonimização (`deletion.ts`) e na tabela de retenção de `docs/context/lgpd.md`.

Detalhe e motivo: `docs/context/tech/07-banco-drizzle.md`.
