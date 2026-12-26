# Base de conhecimento (RAG)

- **Escopo:** bases de conhecimento do tenant, documentos, ingestão (extração, trechos, dado pessoal, vetores), busca, as duas ferramentas, limites do plano e LGPD. Inclui a troca do modelo de vetores (KB3).
- **Specs relacionadas:** `docs/specs/agentes/spec-conhecimento.md`, `spec-seguranca.md`, `spec-interface.md`; fatos medidos em `kb0-inventario.md`
- **Paths do código:** `src/lib/knowledge/`, `src/api/knowledge.ts`, `src/jobs/knowledge.ts`, `src/components/knowledge/`, `src/pages/knowledge-*`, `src/routes/app.knowledge*`, `src/lib/schemas/knowledge.ts`, `src/lib/privacy/`, `src/db/schema/knowledge.ts`, `src/lib/lgpd/knowledge-data.ts`, `src/lib/tools/catalog/conhecimento.ts`, `drizzle/0044_base_conhecimento.sql`, `tests/db/knowledge-*`

## Estado

Fase KB1 feita: criar bases, enviar documentos, preparar (job), conferir trechos, procurar um texto na base,
exportar e excluir. **KB2**: a busca por vetor, a rota, a tela "testar busca" e as ferramentas do conjunto
`conhecimento`, que o `/api/mcp` e o chat (AC3) e os agentes (AG2) usam. **Falta** a resposta automática (AG8). Módulo
desligado por padrão (`KNOWLEDGE_ENABLED`): rotas em 404, o menu "Conhecimento" some (`/api/me` devolve
`knowledge: true` só quando ligado) e o conjunto não é oferecido.

## Banco

`knowledge_base`, `knowledge_document` e `knowledge_chunk`, todas com `tenant_id`, RLS forçado e chaves
estrangeiras compostas com `tenant_id` (a conferência de FK ignora o RLS). Contadores (`documents`, `chunks`,
`chars`) na base, gravados na mesma transação do conteúdo, com a linha travada.

- `embedding` é `vector(1536)` com `STORAGE PLAIN`; `embedding_next` (KB3) fica no padrão. Busca exata, sem índice.
- A extensão `vector` é criada pelo superusuário (`docker/postgres/init.sql`, no `template1` e no `bizu`), nunca
  por migration. A `0044` confere `pg_extension` e falha com a mensagem do que falta.
- Com `KNOWLEDGE_ENABLED=true` e sem a extensão, o servidor não sobe (`src/db/vector-extension.ts`).

## Do envio ao `ready`

1. `POST /api/knowledge/bases/:id/documents`: arquivo (TXT, Markdown, CSV, JSON ou PDF, até `MAX_UPLOAD_MB`) ou
   texto digitado (`source_text`). Sob trava por organização: feature, limite do plano e 200 documentos por dia
   (contados no `audit_log`, então apagar não devolve a vaga).
2. O arquivo vira linha de `file` com `owner_type = knowledge_document`. `/api/files` não lê, apaga nem cria esse
   tipo (`RESERVED_OWNER_TYPES`, `src/lib/files/index.ts`).
3. Job `knowledge.ingest` (`src/lib/knowledge/ingest.ts`), idempotente e fora de transação longa: extrai, divide,
   calcula o SHA-256 do texto, recusa repetido e base cheia, varre dado pessoal, gera os vetores e grava tudo numa
   transação só. Fila `exclusive` por documento, 3 repetições; `knowledge.sweep` (de hora em hora) devolve à fila o
   `pending` ou `processing` parado há mais de 10 minutos, até 500 por rodada, os mais antigos primeiro.

| Situação | Vira |
|---|---|
| Sem texto, longo demais, formato recusado, PDF que estoura prazo ou memória | `failed` (`NO_TEXT`, `TOO_LONG`, `UNSUPPORTED`, `EXTRACT_FAILED`) |
| Mesmo texto já pronto na base; passa de `KNOWLEDGE_MAX_CHUNKS_PER_BASE` | `failed` (`DUPLICATE`, `BASE_FULL`) |
| Provedor fora, limite de taxa, tempo | repete; na última, `failed` `EMBEDDING_FAILED` |
| Sem chave, sem modelo, vetor inválido | `failed` `EMBEDDING_FAILED` |
| Teto do dia da IA ou plano sem a feature | continua `pending` |

**Extração de PDF** (`extract.ts`, `extract-worker.ts`): `unpdf` em `worker_thread`, uma por vez no processo, com
prazo de 30 s e vigia de RSS de 512 MB. `resourceLimits` sozinho não segura descompressão (KB0).

**Trechos** (`chunk.ts`): 1.600 caracteres com 200 de sobreposição; CSV repete o cabeçalho; JSON por elemento de
primeiro nível; `meta` guarda ordem, página e linha.

**Dado pessoal** (`pii.ts`, `src/lib/privacy/patterns.ts`): CPF, CNPJ, cartão, e-mail e telefone no texto e no
título. É aviso, não garantia. `confirm-pii` grava quem confirmou; documento com sinal e sem confirmação não
entra na busca externa.

## Busca (`search.ts`)

`searchKnowledge` não conhece a requisição. Quem chama já conferiu permissão, plano e modo da organização e
passa: `tenantId`, `userId`, `query`, `audience`, `allowedBaseIds` (`"all"` ou lista; **lista vazia é nenhuma
base**), `baseIds` pedidas (só escolhem entre as permitidas), `limit` e `runId`. Só `audience: "internal"` exato
abre as internas; externa aceita apenas lista (`"all"` lança).

1. `searchableBases`: as bases pedidas e permitidas; em audiência externa, só as `external`.
2. Teto de 100.000 trechos por busca (`SEARCH_MAX_CHUNKS`): das bases atualizadas por último às mais antigas,
   entra a que ainda cabe; as outras voltam em `skippedBases`.
3. Um vetor da pergunta por modelo distinto (`embedModel`, `kind = "query"`, fora de transação). Se um falhar,
   a busca inteira falha.
4. Um `withTenant` só de leitura (`nearestChunks`, a única consulta por vetor): base, `model_ref`, documento
   `ready` e, na externa, base que responde a clientes (conferida na própria instrução, porque o provedor
   demora) e documento sem `pii_flags` ou com `pii_confirmed_at`. Com mais de um modelo, a ordem entre bases
   de modelos diferentes é só aproximada.
5. Corte por distância (`SEARCH_MAX_DISTANCE` = 0,69, proposta a confirmar; `kb0-inventario.md`, item 7), até 12 trechos (6 por padrão) e 10.000
   caracteres; relevância é `1 - distância`.

**Falha não é vazio:** erro do modelo vira `KNOWLEDGE_MODEL_UNAVAILABLE` (503, modelo desligado) ou
`KNOWLEDGE_SEARCH_FAILED` (502 ou 503, com `reason`); lista vazia é "nada encontrado". A pergunta e o trecho
não vão para log; a falha do banco grava só o nome e o SQLSTATE.

## Pela ferramenta (`src/lib/tools/catalog/conhecimento.ts`)

`listar_bases_de_conhecimento` e `buscar_na_base_de_conhecimento` chamam `GET /api/knowledge/bases` e
`GET /api/knowledge/search`. Permissão, feature, `read_only`, o limite de 60 por minuto e os 500 caracteres são
da rota: chamar `searchKnowledge` direto pula os cinco.

**Alcance** (`reachOfCaller`, `src/api/knowledge.ts`), sempre do principal, nunca de argumento:

| Quem chama | Bases | Audiência |
|---|---|---|
| Sessão da tela ou principal sem `run` (`mcp`, `assistant`) | todas da organização | interna |
| Principal com `run` | `run.knowledgeBaseIds` (vazia ou ausente é nenhuma) | a da execução; só `"internal"` exato é interna |
| `agent` sem `run` | recusado (`ASSISTANT_NOT_ALLOWED`) | – |

- Para um principal, `base_id` fora do alcance é 404 (`nao_encontrado`), sem gastar vetor. A tela segue
  respondendo vazio. A lista só mostra o que o principal alcança, e o `runId` vai à `ai_usage`.
- A busca usa `blockImpersonatedSession` (`src/api/impersonation.ts`): recusa a sessão personificada e deixa o
  principal. `blockWhileImpersonating` segue recusando os dois em toda escrita.
- **Saída:** a lista devolve id, nome e descrição como dado do produto (é texto da equipe, como o nome das
  etiquetas). Na busca, tudo vai em `thirdParty()`. Para a equipe, trecho com `numero`, texto, relevância e `fonte` (documento,
  base e página), `bases_nao_lidas` e `como_citar`: é o formato que a seção "Fontes" do chat lê (`sourcesOf`). A
  numeração recomeça a cada chamada. Em execução externa, só `numero` e texto, e o corte vira
  `busca_parcial: true`, sem nome, título nem id.
- Falha de busca chega como erro (`erro_interno`), nunca lista vazia.

## Troca do modelo de vetores (`reindex.ts`, KB3)

`ready` → `reindexing` (com `embedding_next_model_ref`) → `ready` no modelo novo. O job `knowledge.reindex` preenche
`embedding_next` em lotes de 128 (só os nulos, então retoma de onde parou); sem nulos, **uma** transação copia para
`embedding`, troca `model_ref` e o modelo da base. A busca segue no modelo antigo até ali.

| No meio da troca | O que acontece |
|---|---|
| Documento novo | Ganha os dois vetores; se o do modelo novo falhar, entra sem ele e o job completa |
| Virada enquanto um documento era preparado | Usa o vetor novo já pedido, ou pede de novo; nunca grava vetor antigo com o modelo novo |
| Virada enquanto uma busca rodava | `nearest` confere o modelo da base depois da consulta e a busca é refeita uma vez |
| Teto do dia, plano sem a base, organização fora do acesso pleno | O job para sem erro; `knowledge.sweep` o devolve à fila de hora em hora |
| Provedor fora, limite de taxa | Repete; na última, desfaz a troca |
| Modelo desligado, sem chave, vetor de outro tamanho | Desfaz a troca na hora |
| Modelo **antigo** indisponível | A troca segue (só usa o novo); documento novo espera em `pending` |

- **Toda escrita trava a base e confere** que ainda é a mesma troca: cancelar no meio não deixa vetor novo.
- Uma troca por base a cada 24 h, contada no `audit_log` (`knowledge.reindex_started`): cancelar ou falhar não
  devolve a vez. O desfecho (`reindexed`, `reindex_cancelled`, `reindex_failed` com o código) também vem de lá.
- O gasto vai para `ai_usage` da organização (`purpose = embedding`, sem pessoa) e conta no teto do dia.

## Rotas (`/api/knowledge/*`)

`knowledge:read` (todos os papéis) lê; `knowledge:manage` (owner e admin) muda, sempre fora da personificação.

| Rota | Faz |
|---|---|
| `GET options` | Modelos de vetores para escolher (`manage`) |
| `GET/POST bases`, `GET/PATCH/DELETE bases/:id` | Base; o `PATCH` não muda o modelo de vetores |
| `GET/POST bases/:id/reindex`, `POST .../reindex/cancel` | Troca de modelo (`manage`): o `GET` traz opções, estimativa, andamento e desfecho; o início responde 202 |
| `GET/POST bases/:id/documents` | Lista (20 por página) e envio (20 por minuto) |
| `GET search?q&baseIds&limit` | Busca por sentido (`knowledge:read`, 60 por minuto por pessoa, `q` até 500). Pede a feature do plano; recusa sessão personificada, `read_only` e navegação vinda de outro site |
| `POST bases/:id/find` | Procura literal (`ILIKE`) nos trechos, títulos e textos ainda não preparados: é o que acha o titular de um dado |
| `GET/DELETE documents/:id`, `GET .../file` | Trechos (20 por página), excluir e baixar o original (sempre anexo) |
| `POST documents/:id/retry`, `.../confirm-pii` | Tentar de novo (`failed` ou `pending`) e confirmar o dado pessoal |

- Base que responde a clientes (`audience = external`), na criação ou na troca, pede senha e 2FA
  (`confirmIdentity`), com 5 tentativas por minuto.
- Organização em `read_only` só apaga documento (`isDocumentDeletion`, `src/api/permissions.ts`).

## Plano

Feature `knowledge` e limites `knowledge_bases` e `knowledge_documents`: **ausente ou `null` é zero**. O seed traz
a proposta 1/20, 3/200 e 10/1.000 (Free, Básico, Pro). Os vetores usam a chave própria da organização, se houver; senão, a da
plataforma, e aí contam no `AI_DAILY_BUDGET_USD`. Não gastam mensagem do plano. Chave própria recusada não cai para a da
plataforma: o documento termina em falha.

## LGPD

`src/lib/lgpd/knowledge-data.ts` é do núcleo (vale com o módulo apagado): a exportação do owner leva
`conhecimento-<organizacao>.json` e os originais (até 200 MB), sem vetores; a exclusão da organização apaga
bases, documentos e trechos; a da pessoa só tira o nome dela (`created_by`, `pii_confirmed_by`).

Conteúdo de documento nunca vai para log, auditoria, erro ou job: a fila leva só os ids.

## Ligar em um servidor

1. Postgres com a extensão (a imagem de `docker/postgres/`; volume que já existe: `docs/context/atualizar-template.md`).
2. `KNOWLEDGE_ENABLED=true` e um provedor de IA com vetores (`openrouter`, `openai` ou `google`); reinicie.
3. `/admin/ia`: cadastre um modelo do tipo vetores, com 1.536 dimensões e preço de entrada.
4. No plano: a feature `knowledge` e os dois limites.

Remoção: apague o que o `npm run check:module-removal -- knowledge` move e as linhas `// módulo:knowledge`. As
tabelas, as permissões e a LGPD ficam, e com elas a exigência do pgvector. Para um Postgres sem a extensão, saem
também, **antes** da primeira aplicação: `src/db/schema/knowledge.ts`, `src/lib/lgpd/knowledge-data.ts` e as
chamadas dele em `deletion.ts` e `export.ts`, e a migration `0044` com a entrada no journal e o snapshot.

**Travas que valem ao mexer:**
- `knowledge_document.attempts` conta antes do trabalho; acima de `MAX_INGEST_ATTEMPTS` o documento vira
  `failed` (quem derruba o processo não volta para sempre). Espera por plano ou teto do dia zera a conta.
- `knowledge.sweep` vai do mais antigo ao mais novo por `attempted_at`: quem não pode andar vai para o fim e não
  ocupa os 500 da rodada. Uma organização ainda pode encher a fila de todas (não há teto de jobs por tenant).
- Abrir a base a clientes é conferido de novo dentro de `updateBase`, com a linha travada (`identityConfirmed`).
- Excluir documento ou base apaga as linhas de `file` na mesma transação; os objetos saem depois do commit.
- Em `.txt`, `.md`, `.csv` e `.json` o tipo vem da extensão, não do navegador.

O agente alcança só as bases da versão dele, com o público dela (`35-agentes.md`). Falta a resposta automática (AG8). As rotas
`/api/knowledge/*` estão na lista negra do núcleo de ferramentas (`37-ferramentas.md`), menos os `GET` de listar
bases e de buscar, que são as duas rotas de leitura das ferramentas.
