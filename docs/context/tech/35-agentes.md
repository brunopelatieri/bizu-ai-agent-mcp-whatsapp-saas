# Agentes

- **Escopo:** cadastro, versões, validação, alcance, teto da organização, permissões, limites do plano, execução com pessoa, teste (playground) em simulação, registro das execuções, exemplos aprovados e dados pessoais. Decisões, sub-agente rodando, chat, gatilhos e avaliação são de outras fases.
- **Specs relacionadas:** `docs/specs/agentes/spec.md` (índice); `spec-agente.md`, `spec-execucao.md`, `spec-ajuste.md`, `spec-seguranca.md`, `spec-interface.md`, `spec-plano.md`
- **Paths do código:** `src/lib/agents/`, `src/api/agents.ts`, `src/api/agent-{guards,runs}.ts`, `src/jobs/agents.ts`, `src/lib/constants/agent-runs.ts`, `src/lib/schemas/agent-runs.ts`, `src/db/schema/agents.ts`, `src/lib/schemas/agent.ts`, `src/lib/lgpd/agent-data.ts`, `src/components/agents/`, `src/pages/app/agentes-*.tsx`, `src/routes/app.agents*.tsx`, `src/routes/app.settings.agents.tsx`, `drizzle/0043_agentes_cadastro.sql`, `tests/db/agent-*.test.ts`; exemplos: `src/lib/agent-tuning/`, `src/api/agent-tuning.ts`, `src/components/agent-tuning/`, `src/lib/schemas/agent-tuning.ts`, `drizzle/0052_agentes_exemplos.sql`

## Estado

AG1 (cadastro), AG2 (execução com pessoa) e EV1 (exemplos) feitas. O agente roda **só no teste do editor, e só simulando**: consulta
de verdade, com as permissões de quem testa, e não grava nada. Modo real é da AG3, sub-agente da AG4, chat e ação na
tela da AG5. As ferramentas são as do núcleo (`37-ferramentas.md`), menos a categoria `configure`. Módulo desligado
por padrão (`AGENTS_ENABLED=false`).

## Arquivos de `src/lib/agents/`

| Arquivo | Faz |
|---|---|
| `limits.ts` | Constantes: situações, superfícies, públicos e tamanhos (seguro para o navegador) |
| `definition.ts` | Definição vazia, hash canônico e campos alterados. O schema Zod está em `src/lib/schemas/agent.ts` |
| `validate.ts` | Regras ao salvar (avisa) e ao publicar (recusa): ciclo, profundidade, credencial, `external`, tetos |
| `reach.ts` | Alcance: o que a versão pode chamar, dentro do teto da organização |
| `tool-catalog.ts` | O que do catálogo do núcleo um agente pode ter |
| `agent-store.ts` | **Único** que lê e escreve `agent` e `agent_version` |
| `settings-store.ts` | **Único** que lê e escreve `agent_tenant_setting` |
| `usage-store.ts` | Limites do plano, a trava da vaga de agente e o uso do mês |
| `terms.ts` | Termo dos agentes e a versão dele (modelo: o proprietário revisa) |

| `compose.ts` | `composeRun`: o **único** montador, só lê. Do mesmo plano sai "o que vai ao modelo" |
| `runner.ts` | `startRun`: confere o dinheiro, toma a vaga, roda o laço e grava o desfecho |
| `recheck.ts` | O que autorizou a execução ainda vale (sessão, banimento, 2FA exigido, vínculo, plano, teto)? Relido no começo, antes de cada passo e ferramenta e a cada 2 s |
| `principal.ts` | Acesso (pessoa ∩ versão ∩ teto ∩ modo) e principal `via: "agent"` |
| `tree.ts` | Prazo, dinheiro e parada de uma árvore, em memória; a primeira causa vence |
| `run-store.ts` | **Único** que escreve em `agent_run` e `agent_run_step`; quem vê o quê |
| `errors.ts` | Códigos, HTTP e situação final de cada parada |
| `instructions.ts`, `model.ts`, `run-content.ts`, `sweep.ts` | Texto do sistema, modelo do agente, o que se guarda (sem CPF, CNPJ, cartão nem credencial, cortado), varredura |

## Tabelas (migrations `0043` e `*_agentes_execucao`)

`agent` (cadastro e rascunho; `tenant_id` nulo é modelo da plataforma, AG6), `agent_version` (imutável por
trigger, só `published_by` pode virar nulo), `agent_tenant_setting` (o teto; ligado sem termo não existe,
por `CHECK`) e `agent_usage_month`. As duas primeiras usam `scopedPolicy()`, as outras `tenantPolicy()`. A
chave estrangeira composta `(agent_id, tenant_id)` impede versão apontando para agente de outra organização.

`agent_run` (uma por execução; `root_run_id` e `depth` já servem à árvore) e `agent_run_step` (chamada ao modelo ou
ferramenta). O registro sobrevive ao agente excluído, pelo nome guardado.

## Rotas (`src/api/agents.ts` e `src/api/agent-runs.ts`)

Ordem: módulo ligado (senão 404) → `sameOrigin` → `authRateLimit` → `requireAuth` → `requireTenant` →
`requirePermission` → `blockWhileImpersonating` → feature `agents` (403 `FEATURE_NOT_IN_PLAN`) → agentes
ligados (403 `AGENTS_DISABLED`) → corpo.

| Rota | Permissão |
|---|---|
| `GET /api/agents/settings` | `agent:read` |
| `PUT /api/agents/settings`, `POST /api/agents/settings/disable` | proprietário; `PUT` que liga ou amplia pede `identity` (403 `IDENTITY_REQUIRED`) |
| `GET /api/agents`, `GET /:id`, `GET /:id/versions[/:versionId]`, `GET /:id/reach` | `agent:read` (sem `agent:manage`, sem o rascunho) |
| `GET /usage`, `/options` (as bases só com `knowledge:read`), criar, editar, rascunho, publicar, restaurar, duplicar, arquivar, excluir | `agent:manage` |
| `POST /:id/playground/preview`, `POST /:id/playground` | `agent:manage`; a execução, 10 por minuto por pessoa |
| `GET /runs`, `GET /runs/:runId` | `agent:read`; sem `agent:manage`, só as próprias (404 nas outras) |
| `POST /runs/:runId/stop` | a pessoa da execução ou `agent:manage` |
| `DELETE /runs/:runId/content` | a pessoa da execução ou o proprietário; aberta, 409 `AGENT_RUN_OPEN` |

**Sessão personificada recebe 403 em todas as de execução, inclusive nas leituras** (A41). Parar e apagar não dependem do
plano nem de os agentes estarem ligados, e ficam abertas em `read_only`.

Em `read_only` continuam abertas desligar tudo, arquivar e excluir (`openWhenReadOnly`,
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

## Execução

1. **Compor:** acesso relido, versão (rascunho só no teste), modelo, ferramentas, instruções, limites. Nada é gravado.
2. **Pagar:** com a chave da plataforma, teto do dia, teto do mês da organização e a vaga de `agent_runs_month`, na mesma
   transação que abre o registro. Sem saldo, recusa **sem chamar o modelo**. Até duas ao mesmo tempo por pessoa
   (`AGENT_BUSY`). Com a chave da organização, nada disso conta: ficam passos e prazo.
3. **Rodar:** `streamModel` com `beforeStep` (relê o acesso), uma ferramenta por vez. No último passo, ou depois de 32
   chamadas, o modelo só responde. Falhou antes da primeira resposta por culpa do provedor ou do Bizu: a vaga volta.
4. **Encerrar:** todo fim tem situação e código (`errors.ts`). A resposta é o texto do último passo.

- **Perdeu acesso no meio, para.** Sessão, vínculo, papel, plano, somente leitura, interruptores e teto são relidos; perder
  **uma** ferramenta encerra, porque o que ela leu já está com o modelo. Não deu para conferir: também para.
- **Parar** grava `cancel_requested_at` e aborta em memória; outro processo percebe na conferência de 2 s. Fechar a página
  **não** para.
- **Escritas do catálogo (M5):** o modelo as vê quando o teto da organização e a pessoa permitem, e no teste todas saem
  `simulated`. `access.autonomous` fica vazio até a AG7: preenchido, escrita sem confirmação sairia sem clique.
  Prova com as onze: `tests/db/agent-writes.test.ts`; escrita nova entra nela por `WRITE_ARGS`.
- **Simulação:** o principal leva `dryRun`, sempre; `real: true` é 400 `AGENT_REAL_NOT_AVAILABLE` até a AG3.
- **Stream:** `application/x-ndjson`, um `AgentRunEvent` por linha (`start`, `text`, `tool`, `step`, `end`). Não é o
  protocolo do AI SDK: a tela dos agentes não depende do módulo do chat. Recusa antes do primeiro pedaço é JSON com o HTTP.
- **Base de conhecimento:** o principal leva as bases e o público da versão, e a rota da busca só alcança essas
  (`36-conhecimento.md`). O pedido do modelo não amplia.
- **`agent.sweep`** (5 min) fecha a execução que o processo deixou aberta (`interrupted`) e poda.
- Agente com 1 passo não chega a usar ferramenta: o último passo só responde.

**Quem lê o conteúdo:** a pessoa da execução e o proprietário. Quem só administra vê ferramentas, situação e custo, com
`contentHidden: true` e os textos nulos. A lista nunca traz conteúdo.

## Exemplos (módulo `agent_tuning`)

Pedido e resposta ideal que entram nas instruções. Tabela `agent_example` (migration `0052`, RLS forçado, sai com o
agente). Desligado por padrão (`AGENT_TUNING_ENABLED`, exige `AGENTS_ENABLED`).

| Arquivo de `src/lib/agent-tuning/` | Faz |
|---|---|
| `examples.ts` | Quem entra (aprovados, na ordem, até 8 e 6.000 caracteres), o bloco delimitado e o hash. Puro |
| `example-store.ts` | **Único** que lê e escreve `agent_example` (a LGPD é direta). Escrita trava a linha do agente |
| `promote.ts`, `import.ts` | "Virar exemplo" e o arquivo JSONL (até 200 linhas) |
| `index.ts` | O que o núcleo descobre por `src/lib/agents/tuning.ts`; devolve nada com o módulo desligado |

- **No modelo:** bloco depois do papel do agente e antes das regras finais; apresentado como demonstração, sem as marcas
  de bloco. `agent_run.examples_hash` guarda o hash do que entrou. Vale na próxima execução, **sem publicar versão**.
- **Só aprovado entra.** Todo exemplo nasce rascunho; aprovar leva o `contentHash` lido; editar volta a rascunho.
  Arquivar tira. Credencial é recusada em toda entrada; dado pessoal é sinalizado (`piiFlags`).
- **Rotas** (`src/api/agent-tuning.ts`): `GET/POST /api/agents/:id/examples`, `PATCH/DELETE …/:exampleId`,
  `…/approve`, `…/archive`, `PUT …/order`, `POST …/import`, `POST /api/agents/runs/:runId/promote`. Todas com
  `agent:manage`, sem sessão personificada **nem no `GET`**, 404 com o módulo desligado. Em `read_only`, só a lista.
- **Virar exemplo:** teste, só quem rodou; botão no produto e gatilho, quem lê o conteúdo; conversa e avaliação,
  ninguém. Conteúdo apagado: 409 `AGENT_RUN_CONTENT_GONE`.
- **Para a AG7 (A40):** aprovar, arquivar, editar ou ordenar aprovado de agente com gatilho armado tem de atualizar
  ou pausar o gatilho; o ponto é o `example-store.ts`.
- **Telas:** aba "Exemplos" do editor e o botão no teste e em "Execuções" (`tuning-slot.ts` descobre
  `src/components/agent-tuning/`). Some sem o módulo (`agentTuning` em `/api/me`).

## Plano e permissões

Features `agents`, `agent_automation`, `agent_auto_reply`; métricas `agents`, `agent_runs_month`,
`agent_replies_month`, `knowledge_mb` (`src/lib/billing/constants.ts`). O seed traz uma proposta por plano
(`SEED_AGENT_LIMITS`). Permissões `agent:read` e `agent:run` (todos), `agent:manage` e `agent:arm` (owner e
admin).

## Telas

`/app/agentes`, `/app/agentes/:id`, `/app/agentes/execucoes[/:id]` e `/app/configuracoes/agentes`. O editor tem o teste ao lado
(aba no celular), com comparação de duas configurações e "o que vai ao modelo"; a conversa de teste vive no navegador
(`use-test-lane.ts`, `run-stream.ts`). O editor salva o rascunho sozinho
(`use-draft.ts`). Quem não tem `agent:manage` vê a versão ativa e o histórico. O menu some sem o módulo
(`agents` em `/api/me`).

## Dados e remoção

`src/lib/lgpd/agent-data.ts` é do núcleo: exporta (`agentes-<organizacao>.json` para o proprietário), solta o
nome de quem escreveu e apaga com a organização, com o módulo ligado ou não. Das execuções, exporta as da própria pessoa
(`execucoes-de-agentes.json`), apaga o conteúdo quando ela sai da equipe ou exclui a conta, quando o cliente ou a conversa
da execução some ou perde mensagens (`purgeRunContentFor`, com as filhas), e poda: conteúdo em
`AGENT_RUN_CONTENT_RETENTION_DAYS` (30), registro em `AGENT_RUN_RETENTION_DAYS` (90), também pelo `maintenance.prune`.
`npm run check:module-removal -- agents` tira `src/lib/agents/`, a rota, as telas, os testes e a rule do módulo (e o
`agent_tuning` junto); `-- agent_tuning` tira só os exemplos. Schema, migration, permissões, features e LGPD ficam.
Os exemplos vão na exportação do proprietário e perdem o nome de quem criou e aprovou quando a conta sai. O texto
fica até o agente ou a organização serem excluídos, **mesmo o que veio da execução sobre um cliente apagado**.
