# Agentes

- **Escopo:** cadastro, versões, validação, alcance, teto da organização, permissões, limites do plano e dados pessoais. Execução, playground, decisões, sub-agente rodando, gatilhos, base de conhecimento e exemplos são de outras fases.
- **Specs relacionadas:** `docs/specs/agentes/spec.md` (índice); `spec-agente.md`, `spec-seguranca.md`, `spec-interface.md`, `spec-plano.md`
- **Paths do código:** `src/lib/agents/`, `src/api/agents.ts`, `src/db/schema/agents.ts`, `src/lib/schemas/agent.ts`, `src/lib/lgpd/agent-data.ts`, `src/components/agents/`, `src/pages/app/agentes-*.tsx`, `src/routes/app.agents*.tsx`, `src/routes/app.settings.agents.tsx`, `drizzle/0042_agentes_cadastro.sql`, `tests/db/agent-*.test.ts`

## Estado

Fase AG1 feita: cadastrar, versionar, publicar e configurar. **Nenhum agente roda** (AG2). O núcleo de
ferramentas (`src/lib/tools/`, fase M2 do MCP) não existe: os conjuntos são uma lista fechada em
`tool-catalog.ts`, sem ferramenta dentro, e publicar com conjunto ou ferramenta é recusado. A lista negra de
rotas do núcleo e `tools/blocked-routes.test.ts` entram com a M2. Módulo desligado por padrão
(`AGENTS_ENABLED=false`).

## Arquivos de `src/lib/agents/`

| Arquivo | Faz |
|---|---|
| `limits.ts` | Constantes: situações, superfícies, públicos e tamanhos (seguro para o navegador) |
| `definition.ts` | Definição vazia, hash canônico e campos alterados. O schema Zod está em `src/lib/schemas/agent.ts` |
| `validate.ts` | Regras ao salvar (avisa) e ao publicar (recusa): ciclo, profundidade, credencial, `external`, tetos |
| `reach.ts` | Alcance: o que a versão pode chamar, dentro do teto da organização |
| `tool-catalog.ts` | Conjuntos de ferramentas (vazios até a M2) |
| `agent-store.ts` | **Único** que lê e escreve `agent` e `agent_version` |
| `settings-store.ts` | **Único** que lê e escreve `agent_tenant_setting` |
| `usage-store.ts` | Limites do plano, a trava da vaga de agente e o uso do mês |
| `terms.ts` | Termo dos agentes e a versão dele (modelo: o proprietário revisa) |

## Tabelas (migration `0042`)

`agent` (cadastro e rascunho; `tenant_id` nulo é modelo da plataforma, AG6), `agent_version` (imutável por
trigger, só `published_by` pode virar nulo), `agent_tenant_setting` (o teto; ligado sem termo não existe,
por `CHECK`) e `agent_usage_month`. As duas primeiras usam `scopedPolicy()`, as outras `tenantPolicy()`. A
chave estrangeira composta `(agent_id, tenant_id)` impede versão apontando para agente de outra organização.

## Rotas (`src/api/agents.ts`)

Ordem: módulo ligado (senão 404) → `sameOrigin` → `authRateLimit` → `requireAuth` → `requireTenant` →
`requirePermission` → `blockWhileImpersonating` → feature `agents` (403 `FEATURE_NOT_IN_PLAN`) → agentes
ligados (403 `AGENTS_DISABLED`) → corpo.

| Rota | Permissão |
|---|---|
| `GET /api/agents/settings` | `agent:read` |
| `PUT /api/agents/settings`, `POST /api/agents/settings/disable` | proprietário; `PUT` que liga ou amplia pede `identity` (403 `IDENTITY_REQUIRED`) |
| `GET /api/agents`, `GET /:id`, `GET /:id/versions[/:versionId]`, `GET /:id/reach` | `agent:read` (sem `agent:manage`, sem o rascunho) |
| `GET /usage`, `/options`, criar, editar, rascunho, publicar, restaurar, duplicar, arquivar, excluir | `agent:manage` |

Em `read_only` continuam abertas desligar tudo, arquivar e excluir (`isOpenWhenReadOnly`,
`src/api/permissions.ts`). A assinatura encerrada já tirou a feature do plano, então, em `read_only`,
ler o cadastro, arquivar e excluir não exigem a feature nem os agentes ligados (`usableOrReadOnly`).

## Regras que moram no código

- **Rascunho:** pode ficar incompleto. Cada gravação leva a `draftUpdatedAt` lida; data velha é 409
  `AGENT_DRAFT_CONFLICT`.
- **Publicar:** a tela manda o `definitionHash` que mostrou; mudou no meio, 409. A versão nova é `n + 1`.
  Exige instruções, descrição de cada sub-agente e, falando com clientes, a identificação.
- **Modelo:** o explícito precisa estar ativo no catálogo, com provedor ligado e preço; o padrão passa por
  `resolveModel`. Conferido antes da transação. Nada aqui chama um modelo.
- **Limite do plano:** `agents` conta os não arquivados, sob `pg_advisory_xact_lock` (`withAgentSlot`), ao
  criar, duplicar e restaurar. Métrica ausente é **zero**.
- **Sub-agente:** só publicado, sem ciclo, até `AGENT_MAX_DEPTH`; agente em uso por outro publicado não se
  exclui (`AGENT_IN_USE`).

## Plano e permissões

Features `agents`, `agent_automation`, `agent_auto_reply`; métricas `agents`, `agent_runs_month`,
`agent_replies_month`, `knowledge_mb` (`src/lib/billing/constants.ts`). O seed traz uma proposta por plano
(`SEED_AGENT_LIMITS`). Permissões `agent:read` e `agent:run` (todos), `agent:manage` e `agent:arm` (owner e
admin).

## Telas

`/app/agentes`, `/app/agentes/:id` e `/app/configuracoes/agentes`. O editor salva o rascunho sozinho
(`use-draft.ts`). Quem não tem `agent:manage` vê a versão ativa e o histórico. O menu some sem o módulo
(`agents` em `/api/me`).

## Dados e remoção

`src/lib/lgpd/agent-data.ts` é do núcleo: exporta (`agentes-<organizacao>.json` para o proprietário), solta o
nome de quem escreveu e apaga com a organização, com o módulo ligado ou não.
`npm run check:module-removal -- agents` tira `src/lib/agents/`, a rota, as telas, os testes e a rule do módulo;
schema, migration, permissões, features e LGPD ficam.
