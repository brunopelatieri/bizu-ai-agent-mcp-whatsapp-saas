# Camada de modelo de IA

- **Escopo:** provedores, catálogo de modelos, chave da plataforma e da organização, chamada ao modelo, erros, custo, cota do mês e tetos em dinheiro. Conversa e telas: `tech/34-assistente-chat.md`.
- **Specs relacionadas:** `docs/specs/assistant-chat/spec-modelo.md`, `spec-limites.md`; versões e fatos dos pacotes em `ac0-inventario.md`
- **Paths do código:** `src/lib/ai/`, `src/db/schema/ai.ts`, `src/api/admin-ai.ts`, `src/lib/schemas/ai.ts`, `src/lib/billing/features.ts`, `src/pages/admin/ai/`, `src/routes/admin/ai.tsx`, `drizzle/0041_camada_modelo_ia.sql`, `drizzle/0045_chave_propria_ia.sql`, `tests/db/ai-budget.test.ts`, `tests/db/ai-keys.test.ts`, `tests/db/admin-ai.test.ts`

## Estado

Fases AC1 e AC7 (chave própria) feitas, e usadas pelo assistente de chat (`tech/34-assistente-chat.md`) e por `/admin/ia`. Módulo desligado por padrão (`AI_CHAT_ENABLED=false`): as rotas respondem 404 e
o menu "IA" some.

## Arquivos de `src/lib/ai/`

| Arquivo | Faz |
|---|---|
| `providers/<id>/index.ts` | Um provedor: `openrouter` (recomendado), `anthropic`, `openai`, `xai`, `google` |
| `registry.ts` | Provedores ativos (`AI_PROVIDERS`); id sem pasta derruba a subida (`src/server.ts`). Script `tsx` chama `loadAiProviders()` antes |
| `keys.ts` | **Único** que lê chave de provedor e que toca `ai_provider_key`. Devolve `AiKey`, opaca em log e JSON |
| `catalog.ts` | Leitura (cache de 30 s) e escrita de `ai_model`, com auditoria |
| `resolve.ts` | Que modelo e que chave rodam; o reserva |
| `run.ts` | `streamModel`, `generateModel` e `embedModel`: **único** caminho até um provedor |
| `errors.ts` | Códigos estáveis e `releasesMessage` |
| `usage.ts`, `usage-store.ts` | Custo em milionésimos de dólar (`bigint`); **único** escritor de `ai_usage` e `ai_usage_month` |
| `budget.ts` | Teto do dia, fatia da organização, teto do turno |
| `ui-stream.ts` | Do stream do modelo ao protocolo de UI do AI SDK, só com o que pode sair; e as mensagens gravadas de volta ao modelo |
| `testing.ts` | Provedor de mentira para testes, sem rede |

`architecture.test.ts` prova as fronteiras: só `providers/` importa pacote `@ai-sdk/<provedor>`, só `run.ts`
chama o AI SDK, só `keys.ts` cita as variáveis de chave.

## Como chamar um modelo

1. `hasFeature(tenantId, "ai_chat")` e a permissão (a camada não confere nenhuma das duas).
2. `resolveModel({ tenantId, surface })`. Lança `AI_NO_MODEL`, `AI_NO_KEY` ou `AI_KEY_INVALID`.
3. Chave da plataforma e mensagem nova: `claimMessage(tenantId)`. Continuação depois de um clique não gasta vaga.
4. `streamModel({ purpose, actor, resolved, instructions, messages, tools, abortSignal })`.
5. Se 4 lançar e `releasesMessage(erro)` for verdadeiro: `releaseMessage(vaga)`.

`streamModel` devolve `{ usageId, model, stream, done }`. `done` resolve em todo desfecho, depois de fechar
a linha de uso, e nunca rejeita. `generateModel` é o mesmo turno sem streaming.

**Execução de agente** (`35-agentes.md`) usa os campos opcionais, que o chat não passa: `params` (temperatura, saída e
raciocínio), `limits` (teto e prazo próprios; com eles, o pedido maior que a janela do modelo é recusado antes de sair),
`toolCallConcurrency`, `beforeStep` (antes de cada chamada; pode pedir só a resposta) e `onCallEnd` (chamada paga, antes das
ferramentas dela). `purpose` é `agent`, `playground` ou `eval`: a linha aberta há muito tempo é medida pelo prazo e pelo
teto da execução, não pelos do chat, e `agentSpendThisMonth` soma só eles. O Google não desliga o raciocínio: `off` vira
o mínimo.

## Chave própria da organização

Tabela `ai_provider_key`: uma por organização e provedor. Rotas e tela em `tech/34-assistente-chat.md`.

- **Cifra:** a de `src/lib/crypto/secrets.ts`, com `aad = ai:<tenantId>:<provider>`. Copiada para outra linha, não decifra.
- **Salvar:** `validateKey` antes. Recusada é 422 `AI_KEY_REFUSED`; sem conseguir testar (403, 429, 5xx, rede) é 502
  `AI_KEY_UNCHECKED`. Nos dois casos nada é gravado, e a chave anterior fica como estava.
- **Estado:** `active` ou `invalid`. A que **não decifra** é lida como `invalid`, nunca como ausente: ausente cairia na
  chave da plataforma. O banco não muda, então corrigir a variável de cifra a devolve.
- **Recusa em uso:** o módulo suspeita, `validateKey` confirma e `run.ts` chama `markKeyInvalid`, em turno e em vetores.
  Só marca a linha lida (`updated_at` com precisão de milissegundo, a do `Date`): turno antigo não derruba a chave recém-trocada. 403 nunca marca.
- **Dinheiro:** não gasta a cota do mês nem os tetos em dólar, e modelo sem preço roda. A linha de `ai_usage` sai com
  `key_origin = tenant`; o custo dela é informativo.
- **Vetores:** seguem a mesma ordem de chave, inclusive na ingestão da base de conhecimento.
- Quem lista usa `listTenantKeys` (situação e quatro últimos caracteres). Auditoria: `ai.key_saved`, `ai.key_removed` e
  `ai.key_invalidated`, só com o provedor.
- Rotação da cifra: `tech/26-seguranca.md`. Exclusão da organização: `src/lib/lgpd/ai-data.ts`.

## Vetores

`embedModel({ purpose: "embedding", modelRef, values, kind, tenantId, userId })` devolve `{ vectors, tokens,
costMicroUsd }`, na ordem dos textos. Quem usa hoje é a base de conhecimento (`tech/36-conhecimento.md`).

- O modelo é uma linha de `ai_model` com `kind = embedding` e `dimensions` (o banco exige os dois juntos; sem
  padrão, reserva, portal nem tokens de saída). A base aceita só 1.536 (`KNOWLEDGE_DIMENSIONS`, `constants.ts`).
- `resolveEmbedding` não tem substituto: outro modelo geraria vetores que não se comparam.
- Só provedor com `createEmbeddingModel`: `openrouter`, `openai` e `google`. No OpenRouter o tamanho vai por
  `extraBody.dimensions` (o pacote ignora a opção da chamada); no Google, `taskType` diz se é documento ou pergunta.
- Lotes de 64 textos, dois ao mesmo tempo, sem repetição automática. Vetor zero, não finito ou de outro tamanho
  derruba a chamada (`AI_ERROR`).
- Uma linha de `ai_usage` por chamada (`purpose = embedding`). Com a chave da plataforma valem o teto do dia e a
  fatia da organização, relidos entre lotes; **não** há vaga de mensagem. Sem número do provedor, os tokens são
  estimados pelo tamanho, nunca `NaN`.
- Nunca chame dentro de uma transação.

## Regras de escolha

- Só roda modelo ligado, de provedor registrado, com chave. Com a chave da plataforma, também com preço de
  entrada e de saída: sem preço não há teto.
- Chave própria **inválida nunca cai para a da plataforma**, nem no reserva. O reserva usa a mesma origem de
  chave do principal.
- Reserva: só antes do primeiro pedaço e só em `AI_PROVIDER_UNAVAILABLE` (uma repetição do mesmo modelo, depois
  o reserva). 400, 401, 402 e 403 não trocam de modelo.
- Chave da plataforma recusada vira `AI_NO_KEY` (503) para a pessoa e uma linha no log para quem opera.

## Dinheiro

| Trava | Onde | Falha |
|---|---|---|
| Mensagens por mês | `ai_messages_month` do plano; `ai_usage_month`, em uma instrução SQL | **Ausente ou `null` = 0**, ao contrário dos outros limites |
| Teto do dia | `AI_DAILY_BUDGET_USD`, soma de todas as organizações e do `/admin`, dia em UTC | `AI_BUDGET_REACHED` 429; `0` desliga a chave da plataforma |
| Fatia da organização | `AI_TENANT_DAILY_SHARE_PCT` do teto | o mesmo, só para ela |
| Teto do turno | `AI_TURN_BUDGET_USD`, conferido entre passos | o turno termina em `error` |
| Portal, por mês | `portal_monthly_cap`; `claimPortalMessage` sobre `portal_messages`, em uma instrução SQL. Sem teto, só conta | `AI_PORTAL_UNAVAILABLE` 503. Vale também com chave própria |
| Portal, por cliente e dia | `portal_daily_per_customer`; `customerMessagesToday` sobre `ai_usage`, dia de Brasília; a recusa do modelo conta | `AI_PORTAL_DAILY_LIMIT` 429. Vale também com chave própria |

- Os três tetos em dinheiro valem só com a chave da plataforma. O teto do turno é conferido **entre** passos:
  o passo em curso termina, então o gasto pode passar do teto por um passo.
- No portal, a linha de `ai_usage` nasce na transação que tomou a conversa (`openUsageIn`) e chega a `streamModel` por `usageId`: é ela
  que conta no limite do dia. Turno que nem chamou o modelo a encerra com `abandonUsage`, e ela não conta.
- A linha de `ai_usage` abre antes da chamada (não abriu: não roda) e é atualizada a cada passo. Processo caiu:
  conta o pior caso (`AI_TURN_BUDGET_USD`) até o `maintenance.prune` fechá-la com `AI_INTERRUPTED`.
- Custo informado pelo provedor (OpenRouter) vale quando é maior que zero; senão, tokens × preço do catálogo.
- `ai_usage` não guarda conteúdo. Poda em `AI_USAGE_RETENTION_DAYS`.
- Devolve a vaga: só erro **antes** do primeiro pedaço. Parada da pessoa e tempo limite não devolvem.

## Privacidade e erros

- O erro do provedor nunca sai de `src/lib/ai/`: a mensagem pode trazer o corpo do pedido ou parte da chave. Para a
  rota vai um `AiError`; para o log, provedor, código, status e origem da chave.
- Cada módulo passa chave **e** endereço explícitos (os pacotes leem os dois do ambiente se faltarem) e pede o que
  o provedor oferece contra guarda de dados: `store: false` na OpenAI e na xAI, sem coleta no OpenRouter.
- Nenhuma ferramenta executada pelo provedor (busca, código, leitura de URL).
- A camada gratuita do Google usa os dados para treinar: só para teste.

As partes do `stream` trazem `providerMetadata`, raciocínio e o erro cru do provedor: `uiStreamResponse` (`ui-stream.ts`) os
tira antes do navegador e do banco. `AI_RATE_PER_MIN` é aplicado na rota do chat. `kind: "continue"` não gasta a cota do
plano: quem o decide é o servidor, pela conversa gravada, nunca o corpo do pedido. O erro cru de ferramenta
(`tool-error`) também não sai: `tool-adapter.ts` nunca lança, e o do SDK (nome inventado, argumento quebrado) vira texto próprio.

`tool-adapter.ts` leva as ferramentas do núcleo (`37-ferramentas.md`) ao AI SDK: `toAiSdkTools` e `toolStops`. Em turno com
ferramentas, `run.ts` pula o reserva que não tem a capacidade `tools`.

`usage-store.ts` também conta mensagens por pessoa (`monthlyMessagesByPerson`) e atende a LGPD (`forgetUsageActor`,
`deleteTenantUsage`), na transação de `src/lib/lgpd/ai-data.ts`.

## `/api/admin/ai/*` e `/admin/ia`

| Rota | Quem |
|---|---|
| `GET providers` (id, nome da variável, se há chave) e `GET models` | `platform_owner` |
| `POST models`, `PATCH` e `DELETE models/:id` | `platform_owner`, com `identity` (senha e código do 2FA), fora da personificação, 5 por minuto |
| `GET usage?days=7\|30\|90` (`truncated`: passou de 200 linhas por organização e dia) | plataforma, inclusive suporte |

Regras do catálogo: um padrão só, sempre ligado; provedor não muda na edição; reserva não fecha ciclo; saída máxima
cabe na janela; PDF não vale na xAI. Auditoria `ai.model_created`, `ai.model_updated` e `ai.model_deleted`, sem o id do modelo.

`/api/me` devolve `usage.ai_messages_month`, `limits.ai_messages_month` (sempre presente) e, com o módulo ligado, `ai: { admin, chat? }`.

## Ligar em um servidor

1. `AI_CHAT_ENABLED=true`, `AI_PROVIDERS=openrouter`, `AI_OPENROUTER_API_KEY`; reinicie.
2. `/admin/ia`, aba "Modelos": cadastre o modelo **com preço** e marque como padrão. Com `AI_SEED_MODEL`, o
   `db:seed` cria um em catálogo vazio, sem preço: falta preenchê-lo.
3. Nos planos: feature `ai_chat` e "mensagens de IA por mês".

Provedor novo e modelo novo: `docs/context/receitas.md`. Remoção: `npm run check:module-removal -- ai_<provedor>`.
