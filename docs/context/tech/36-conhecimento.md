# Base de conhecimento (RAG)

- **Escopo:** bases de conhecimento do tenant, documentos, ingestão (extração, trechos, dado pessoal, vetores), limites do plano e LGPD. A busca e a ferramenta dos agentes são da KB2; a troca do modelo de vetores, da KB3.
- **Specs relacionadas:** `docs/specs/agentes/spec-conhecimento.md`, `spec-seguranca.md`, `spec-interface.md`; fatos medidos em `kb0-inventario.md`
- **Paths do código:** `src/lib/knowledge/`, `src/api/knowledge.ts`, `src/jobs/knowledge.ts`, `src/components/knowledge/`, `src/pages/knowledge-*`, `src/routes/app.knowledge*`, `src/lib/schemas/knowledge.ts`, `src/lib/privacy/`, `src/db/schema/knowledge.ts`, `src/lib/lgpd/knowledge-data.ts`, `drizzle/0044_base_conhecimento.sql`, `tests/db/knowledge-*`

## Estado

Fase KB1 feita: criar bases, enviar documentos, preparar (job), conferir trechos, procurar um texto na base,
exportar e excluir. **Ainda não há busca por vetor nem ferramenta**: nenhum agente nem o assistente lê a base
(KB2). Módulo desligado por padrão (`KNOWLEDGE_ENABLED`): rotas em 404 e o menu "Conhecimento" some
(`/api/me` devolve `knowledge: true` só quando ligado).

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
título. É aviso, não garantia. `confirm-pii` grava quem confirmou; documento com sinal e sem confirmação não vai
entrar na busca externa (KB2).

## Rotas (`/api/knowledge/*`)

`knowledge:read` (todos os papéis) lê; `knowledge:manage` (owner e admin) muda, sempre fora da personificação.

| Rota | Faz |
|---|---|
| `GET options` | Modelos de vetores para escolher (`manage`) |
| `GET/POST bases`, `GET/PATCH/DELETE bases/:id` | Base; o modelo de vetores não muda depois de criada |
| `GET/POST bases/:id/documents` | Lista (20 por página) e envio (20 por minuto) |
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

As rotas `/api/knowledge/*` estão na lista negra do núcleo de ferramentas (`37-ferramentas.md`), menos os `GET` de
listar bases e de buscar (`/api/knowledge/search`, da KB2).
