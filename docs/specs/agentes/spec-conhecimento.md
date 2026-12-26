# SPEC, parte 4: base de conhecimento (RAG)

- **Índice:** `spec.md`. **Fases:** KB0 (inventário), KB1 (bases e ingestão), KB2 (busca e
  ferramenta), KB3 (troca de modelo de vetores).
- **Pasta:** `src/lib/knowledge/`. Módulo `knowledge`, ligado por `KNOWLEDGE_ENABLED`.
- Serve o chat e os agentes. Não depende do módulo `agents`.

## Arquivos

| Arquivo | Responsabilidade |
|---|---|
| `base-store.ts`, `document-store.ts` | **Únicos** leitores e escritores de `knowledge_base` e `knowledge_document` |
| `chunk-store.ts` | Único leitor e escritor de `knowledge_chunk`. A única consulta vetorial do projeto mora aqui |
| `extract.ts` | Do arquivo para texto: texto puro, CSV, JSON e PDF |
| `chunk.ts` | Divisão do texto em trechos |
| `ingest.ts` | O job de preparação de um documento |
| `search.ts` | A busca: vetor da pergunta, consulta, corte e formato |
| `reindex.ts` | Troca do modelo de vetores de uma base |
| `pii.ts` | Varredura de padrões de dado pessoal, só para avisar. Usa `findPersonalData` de `src/lib/privacy/patterns.ts` (núcleo, `spec-agente.md`) |
| `extract-worker.ts` | O código de extração que roda fora da thread principal |
| `limits.ts` | Constantes |

A ferramenta fica no núcleo, em `src/lib/tools/catalog/conhecimento.ts`, e só fala com a rota,
como toda ferramenta.

## Banco: pgvector (KB0)

O Postgres do projeto é `postgres:16-alpine` e **não tem pgvector** (conferido em
`docker-compose.yml`, `docker/compose.prod.yml` e no CI).

- **Imagem (PA15, revista depois da KB0):** imagem própria, `postgres:16-alpine` com o pgvector
  compilado, a partir de um `Dockerfile` em `docker/postgres/`, com a versão do pgvector fixada.
  A imagem publicada (`pgvector/pgvector:1.0.0-pg16-trixie`) existe, mas é Debian: trocar a base
  Alpine por ela muda a ordenação de texto e corrompe índices em volume existente, sem aviso
  (`kb0-inventario.md`, item 2). Mantendo a base, **não há `REINDEX`**. Nos três lugares: os
  dois `compose` passam a construir a imagem, e o CI a constrói antes de subir o serviço. Como
  a produção recebe a imagem (construir no servidor ou publicar em registro) é desenhado na KB1,
  e volta ao proprietário se mudar o deploy. **Conferido na KB0:** compila em 193 s e a extensão
  é criada. **Não conferido:** a suíte de banco nessa imagem e os tempos de busca, que a KB0
  mediu na imagem Debian; a KB1 roda a suíte e refaz as medidas nela.
- **Extensão:** `CREATE EXTENSION IF NOT EXISTS vector` entra em `docker/postgres/init.sql`,
  que roda como superusuário na criação do volume. **Não cabe em migration:** `bizu_owner` é
  `NOSUPERUSER` (conferido). **No `template1` e no `bizu` (KB0):** só no `bizu`, a restauração
  do backup falha. A KB1 ajusta também o `restore-test.sh` e o guia de restauração.
- **Memória compartilhada (KB0):** `shm_size: 256mb` no serviço `postgres` dos dois `compose`.
  Com os 64 MB padrão do Docker, a manutenção paralela de tabela grande falha.
- **Volume que já existe:** o `init.sql` não roda de novo. O guia de atualização traz o comando
  manual, por banco, como superusuário. A migration da fatia começa conferindo `pg_extension`
  e falha com a mensagem do que falta, em vez de falhar no `CREATE TABLE`.
- **Postgres gerenciado, de terceiros:** vale o que o provedor permite. Sem a extensão, o
  projeto derivado remove o módulo.
- **Remoção do módulo:** além da pasta e da linha de registro, sai o arquivo de schema e a
  migration da fatia, **antes** da primeira aplicação. Depois de aplicada, a remoção pede uma
  migration que apaga as três tabelas. `check:module-removal -- knowledge` confere os arquivos.
- **Subida:** com `KNOWLEDGE_ENABLED=true` e sem a extensão, a aplicação não sobe e diz por quê.

Limites do pgvector lidos no README (1.0.0): `vector` guarda até 16.000 dimensões e **indexa
até 2.000**; `halfvec` indexa até 4.000. Por isso a dimensão fixa é 1536 (A24): cabe em
qualquer índice futuro sem trocar o tipo da coluna.

## Modelo de dados

Três tabelas de tenant, com `tenantPolicy()`, `enableRLS()` e `FORCE ROW LEVEL SECURITY`.

### `knowledge_base`

| Coluna | Observações |
|---|---|
| `id`, `tenant_id` (`CASCADE`), `name` (único por organização), `description` | A descrição é o que o modelo lê para escolher a base |
| `audience` | `internal` (só a equipe) ou `external` (pode ser usada em resposta a clientes). Mudar para `external` pede `confirmIdentity` e mostra os documentos sinalizados (abaixo, "Base que passa a responder a clientes") |
| `embedding_model_ref` | `provedor:id` de um `ai_model` com `kind = embedding` e `dimensions = 1536` |
| `embedding_next_model_ref` | Preenchido durante a troca de modelo (KB3) |
| `status` | `ready`, `reindexing` |
| `documents`, `chunks`, `chars` | Contadores |
| `created_by`, `created_at`, `updated_at` | |

### `knowledge_document`

| Coluna | Observações |
|---|---|
| `id`, `tenant_id`, `base_id` (`CASCADE`) | |
| `source` | `file` ou `text` |
| `file_id` | A linha de `file` (`owner_type = knowledge_document`). Nulo em `text` |
| `title` | Até 200 caracteres; padrão, o nome do arquivo |
| `status` | `pending`, `processing`, `ready`, `failed` |
| `error_code` | `NO_TEXT`, `TOO_LONG`, `UNSUPPORTED`, `BASE_FULL`, `EMBEDDING_FAILED`, `EXTRACT_FAILED` |
| `content_hash` | SHA-256 do texto extraído: documento repetido na mesma base é recusado |
| `chars`, `chunks`, `tokens` | |
| `pii_flags` | text[]: padrões encontrados pela varredura (`cpf`, `cnpj`, `card`, `email`, `phone`). Não impede o uso interno |
| `pii_confirmed_at`, `pii_confirmed_by` | Nulos até uma pessoa com `knowledge:manage` confirmar, documento por documento, que ele pode responder a clientes. **Documento com `pii_flags` e sem confirmação não entra na busca externa** |
| `created_by`, `created_at`, `processed_at` | |

### `knowledge_chunk`

| Coluna | Observações |
|---|---|
| `id`, `tenant_id`, `base_id`, `document_id` (`CASCADE`), `seq` | Único (`document_id`, `seq`) |
| `content` | O texto do trecho |
| `embedding` | `vector(1536)`, não nulo |
| `model_ref` | Com que modelo o vetor foi gerado. A busca filtra por ele |
| `embedding_next` | `vector(1536)`, nulo fora da troca de modelo |
| `tokens` | |
| `meta` | jsonb: página (PDF), linha (CSV), posição |

Índice: btree (`tenant_id`, `base_id`). **Sem índice vetorial** (A25).

Tamanho: um vetor de 1536 números ocupa cerca de 6 KB. Uma base cheia (20.000 trechos) pesa
perto de 169 MB com o texto (medido na KB0), e o dobro durante a troca de modelo. Entra no
backup do Postgres como qualquer tabela; restaurar exige a extensão no destino.

**Armazenamento (KB0):** a migration põe `STORAGE PLAIN` **só na coluna `embedding`**: a busca
leva metade do tempo. `embedding_next` fica no padrão; com as duas em `PLAIN` o `INSERT` falha
por tamanho de linha.

## Limites

| Limite | Valor | Onde |
|---|---|---|
| Bases por organização | Limite `knowledge_bases` do plano | `POST /api/knowledge/bases`, com trava contra corrida |
| Documentos por organização | Limite `knowledge_documents` do plano | Na criação do documento |
| Trechos por base | `KNOWLEDGE_MAX_CHUNKS_PER_BASE` (20.000) | Na ingestão: `BASE_FULL` |
| Texto por documento | `KNOWLEDGE_MAX_DOC_CHARS` (500.000) | Na ingestão: `TOO_LONG` |
| Arquivo | `MAX_UPLOAD_MB` do projeto (10) e a cota `storage_mb` | `uploadFile` |
| Bases por agente | 5 | `validate.ts` do agente |
| Documentos preparados por dia, por organização | 200 (`limits.ts`) | Na criação do documento e no `retry`: passou, `KNOWLEDGE_DAILY_LIMIT` |
| Troca de modelo de vetores | 1 por base a cada 24 horas | `POST …/reindex` |

Os dois últimos existem porque o gasto com vetores **não** entra no teto mensal dos agentes
(`agent_tenant_setting.monthly_budget_micro_usd`): a base funciona sem o módulo `agents`. Sem
eles, enviar, apagar e reenviar documentos grandes gastaria sem nenhum teto da organização
reagir. Acima deles valem o teto diário e a fatia por organização do item 2.

Limite de plano ausente vale 0 (A35), lido por `src/lib/knowledge/limits.ts` (o módulo não
depende do `usage-store.ts` dos agentes). A feature é `knowledge`.

## Fontes e ingestão (KB1)

**Fontes da primeira versão:** arquivo (`text/plain`, `text/csv`, `application/json`,
`application/pdf`: os tipos que `/api/files` já aceita, menos imagem) e texto digitado. Arquivo
Markdown entra como texto puro. Fora: endereço da web, DOCX, XLSX, imagem, áudio e PDF
digitalizado.

**Envio:** `POST /api/knowledge/bases/:id/documents`, `multipart/form-data` ou JSON com `text`.
Rota própria, que chama `uploadFile` com `owner_type = knowledge_document`. As rotas genéricas
`/api/files*` passam a recusar esse `owner_type`: o arquivo de uma base só é lido por quem tem
`knowledge:read`, pela rota da base. O documento nasce `pending`, e o job entra na fila.

**Job `knowledge.ingest`** (`{ tenantId, documentId }`). **Não roda dentro de uma transação:**
cada leitura e cada gravação abre um `withTenant` curto; extração e chamada de vetores
acontecem fora, sem conexão presa. Só o passo 7 é uma transação, e ela não espera ninguém.

1. Marca `processing`. Documento que já está `ready` com o mesmo `content_hash` não é refeito.
2. **Extrai o texto** (`extract.ts`). Texto, CSV e JSON: decodificação UTF-8, com a guarda de
   tamanho. PDF: por biblioteca a escolher na KB0 (o projeto **não tem** extração de PDF hoje;
   a escolha olha licença, tamanho, se roda no Node sem binário nativo e se resiste a PDF
   malicioso). PDF sem texto: `NO_TEXT`. **A extração de PDF nunca roda na thread principal:**
   roda em worker thread ou em processo filho, e quem chamou a encerra à força (`terminate` ou
   `kill`) passado o limite de tempo **ou de memória**. O teto de memória é um **vigia de RSS**
   na thread que chamou (KB0): `resourceLimits` não limita a descompressão, e um PDF de 10 MB
   pode pedir cerca de 10 GB. Como o RSS é do processo inteiro, roda **uma extração por vez**
   em cada processo. Biblioteca: `unpdf` (KB0). Um temporizador
   no mesmo processo não interrompe código síncrono, e com `JOBS_MODE=inline` esse processo é
   o servidor web: um PDF malformado pararia o atendimento de todas as organizações. Estouro de
   tempo ou de memória vira `EXTRACT_FAILED`, sem nova tentativa automática.
3. **Normaliza:** espaços, quebras, caracteres de controle fora.
4. **Varre padrões de dado pessoal** (`pii.ts`) e grava `pii_flags`. Não bloqueia a
   preparação: o documento fica `ready` e a equipe pode usá-lo. Mas documento com sinal **não
   entra na busca externa** até alguém com `knowledge:manage` confirmar na tela ("este
   documento parece ter dados pessoais e a base responde a clientes"), o que grava
   `pii_confirmed_at`. A regra é do documento, não do momento do envio: vale igual para o que
   já estava na base quando ela virou `external`.
5. **Divide em trechos** (`chunk.ts`): divisão recursiva por parágrafo, linha, frase e palavra,
   com 1.600 caracteres por trecho e 200 de sobreposição. CSV: por linhas, repetindo o
   cabeçalho em cada trecho. JSON: por elemento de primeiro nível. Os números são ponto de
   partida, calibrados na KB0. **(AG0)** O algoritmo é escrito do zero, sem porte: o divisor do
   `@mastra/rag` embute código de terceiros sem crédito (`spec-referencias.md`, "Licenças"; P8).
6. **Gera os vetores** com `embedModel`, em lotes de 64 trechos e 2 chamadas em paralelo.
7. **Grava** em uma transação: apaga os trechos antigos do documento, insere os novos,
   atualiza contadores e marca `ready`. Trecho sem vetor nunca existe.

O job é idempotente, e por isso **pode** ser repetido pelo pg-boss (3 tentativas, com espera
crescente), ao contrário de `agent.run`. Esgotadas, o documento fica `failed`, com o código, e
a tela oferece tentar de novo.

**O texto do documento é dado, nunca instrução.** A ingestão não interpreta o conteúdo. O
trecho volta da busca marcado como conteúdo de terceiros.

## Vetores (`embedModel`)

Nova função de `src/lib/ai/run.ts` (Impacto no assistente de chat, item 2). É o único caminho
até um modelo de vetores.

```ts
embedModel(input: {
  purpose: "embedding";
  modelRef: string;                       // ai_model com kind = "embedding"
  values: string[];
  kind: "document" | "query";             // o provedor que distingue recebe a dica
  tenantId: string; userId: string | null;
  runId?: string;
}): Promise<{ vectors: number[][]; tokens: number; costMicroUsd: number | null }>;
```

- **Provedores (PA8):** OpenRouter, OpenAI e Google, pelo método opcional
  `createEmbeddingModel` do módulo de cada um. Anthropic e xAI não têm modelo de vetores no AI
  SDK; os módulos deles não implementam o método.
- **Dimensão:** o catálogo guarda `dimensions`. Uma base só aceita modelo que entrega 1536, de
  fábrica ou por redução (o parâmetro `dimensions` da OpenAI nos modelos da geração 3, e
  `outputDimensionality` no Google). Quem aplica a redução é o módulo do provedor. **Pelo
  OpenRouter (KB0):** `providerOptions` é ignorado; o 1536 só sai por
  `extraBody: { dimensions: 1536 }` na criação do modelo.
- **Vetor inválido (KB0):** `embedModel` recusa vetor todo zero ou com número não finito, antes
  de gravar e antes de buscar. O banco aceita o vetor zero, e a distância vira `NaN`.
- **Mesma origem de chave** que o resto da camada (C6 do chat): plataforma ou organização.
- **Medição:** uma linha de `ai_usage` por chamada, `purpose = embedding`. O Google não devolve
  a contagem de tokens de vetores pelo SDK (lido no código do AI SDK); nesse caso o uso é
  estimado pelo tamanho do texto, com `cost_source = estimated`. Nunca grava `NaN`.
- **Paralelismo explícito:** o padrão do SDK é ilimitado; aqui, 2.
- **Dentro dos tetos:** teto diário e fatia por organização do item 2. Vetores de documento
  rodam em job, e teto estourado deixa o documento `pending` para a próxima janela.

### Base que passa a responder a clientes

Mudar `audience` de `internal` para `external` (`PATCH`, com `confirmIdentity`) é o momento em
que conteúdo escrito para a equipe passa a poder sair para quem escrever ao número.

- A tela mostra antes: "tudo nesta base pode ser lido por quem escrever ao número", a
  contagem de documentos e a lista dos que têm `pii_flags`.
- Os sinalizados **ficam fora da busca externa**, um por um, até `POST
  /api/knowledge/documents/:id/confirm-pii`. Não há "confirmar todos".
- A varredura é por padrão e não vê nome, endereço nem dado sensível escrito por extenso. Por
  isso o aviso é sobre a base inteira, e não só sobre os sinalizados.
- A volta (`external` para `internal`) vale na busca seguinte e não pede senha.

Um modelo por base. Bases diferentes podem ter modelos diferentes. Modelo desligado no catálogo
deixa a base legível e sem busca (`KNOWLEDGE_MODEL_UNAVAILABLE`), até a troca de modelo.

## Busca (KB2)

`GET /api/knowledge/search?q&baseIds&limit`, com `requirePermission("knowledge:read")`, 60 por
minuto por pessoa, `q` até 500 caracteres.

1. **Bases:** as pedidas ∩ as da organização. **Havendo `principal.run`, qualquer que seja a
   origem** (`via: "agent"`, ou `via: "assistant"` no agente dentro do chat), ∩
   `principal.run.knowledgeBaseIds`; **lista vazia significa nenhuma base**, não todas. Com
   `principal.run.audience = external`, só as `external`. Sobrou nada: resposta vazia, sem
   chamar o provedor. Sem `principal.run` (o chat sem agente, o MCP), valem as que a pessoa
   pode ler.
2. **Vetor da pergunta:** `embedModel` com `kind = "query"`, uma vez por modelo distinto entre
   as bases (quase sempre um). É gerado **antes** da consulta, fora de transação.
3. **Consulta**, em um `withTenant` que só faz a consulta, sempre com o filtro da base
   **antes** da comparação. Com audiência `external`, entra mais um filtro: só trecho de
   documento sem `pii_flags` ou com `pii_confirmed_at` (junção com `knowledge_document`):

   ```sql
   SELECT id, base_id, document_id, seq, content, meta,
          embedding <=> $1 AS distance
   FROM knowledge_chunk
   WHERE base_id = ANY($2) AND model_ref = $3
     AND ($5 = false OR document_id IN (            -- $5: audiência externa
           SELECT id FROM knowledge_document
           WHERE base_id = ANY($2)
             AND (pii_flags = '{}' OR pii_confirmed_at IS NOT NULL)))
   ORDER BY embedding <=> $1
   LIMIT $4;
   ```

   Distância de cosseno. Busca exata: o Postgres lê os trechos das bases pedidas e ordena.
4. **Corte:** trecho com distância acima do limiar é descartado. O limiar é uma constante
   (`limits.ts`): **0,69, proposta medida na KB2 (2026-12-25), a confirmar pelo proprietário**
   (`kb0-inventario.md`, item 7). Não perde resposta certa nos três modelos medidos, mas só corta o
   muito distante.
5. **Resposta:** até 6 trechos (máximo 12), cada um com o texto, a base, o documento (id e
   título), a página quando há, e a relevância. Total cortado em 10.000 caracteres (seis
   trechos inteiros de 1.600).

**Falha não é vazio.** Provedor fora do ar, modelo indisponível ou teto estourado devolvem 502
ou 503 com código (`KNOWLEDGE_SEARCH_FAILED`), e a ferramenta devolve `fail`. "Nenhum trecho
encontrado" é `ok`, com a lista vazia. O modelo precisa saber a diferença para não responder
"não há nada sobre isso" quando a busca caiu (porta do MCP, lição do ZAP).

**Por que exata (A25).** Com RLS, um índice aproximado (HNSW) escolhe os vizinhos mais próximos
de **todas** as organizações e só então aplica o filtro: a busca devolve menos trechos do que
devia, ou nenhum. O pgvector tem busca iterativa para isso, mas ela precisa de ajuste por
consulta. Com o teto de 20.000 trechos por base e o filtro por `base_id`, a busca exata lê um
conjunto pequeno. A KB0 mede o tempo real. Índice aproximado, busca híbrida (texto mais vetor)
e reordenação entram quando a medição pedir, em fase nova (A30).

### A ferramenta

Em `src/lib/tools/catalog/conhecimento.ts`, conjunto `conhecimento` (Impacto no MCP, item 6):

| Ferramenta | Categoria | Rota | Permissão | Observações |
|---|---|---|---|---|
| `listar_bases_de_conhecimento` | `read` | `GET /api/knowledge/bases` | `knowledge:read` | Nome, descrição e id. Não é `external`: a execução que fala com terceiros não precisa escolher base |
| `buscar_na_base_de_conhecimento` | `read` | `GET /api/knowledge/search` | `knowledge:read` | Argumentos: `consulta` e `base_id` opcional. Resultado em `thirdParty()`, com a fonte. `external: true` |

- A ferramenta **não recebe organização** nem lista de bases por fora: o filtro vem do
  principal. `base_id` do modelo só escolhe **entre** as permitidas.
- No chat sem agente, a pessoa busca em todas as bases que pode ler (até o limite
  `knowledge_bases` do plano). Em agente, só nas da versão (até 5). Em resposta automática, só
  nas `external` da versão.
- **Teto de trechos por consulta (KB0):** uma busca soma no máximo **100.000 trechos**, o que a
  KB0 mediu em cerca de 1 s (é o que um agente já alcança, com 5 bases de 20.000). Passando
  disso, a busca fica com as bases atualizadas por último que cabem no teto, e o resultado diz
  quais ficaram de fora: nunca corta em silêncio. O número fica em um lugar só. **O valor e a
  regra de corte são proposta da sessão principal, a confirmar pelo proprietário.**
- O conjunto `conhecimento` entra no teto das três origens como qualquer conjunto: o owner o
  liga para o chat (`ai_tenant_setting.sets`; Impacto no assistente de chat, item 10), para os
  agentes (`agent_tenant_setting.tool_sets`) e, se quiser, em uma conexão MCP. A tela
  "Assistentes" oferece o conjunto a **toda** conexão, nova ou já existente, sempre desligado;
  nenhuma conexão o ganha sozinha (PA13).

### Citação

- O resultado traz, por trecho, um número e a fonte. As instruções fixas pedem que o modelo
  cite o número (`[1]`) ao usar um trecho.
- A tela **não confia** no texto do modelo para listar fontes: a seção "Fontes" da resposta sai
  dos resultados de ferramenta daquele turno, com link interno para o documento
  (`/app/conhecimento/<base>/<documento>`). Link interno é clicável (PC11 do chat).
- Na resposta automática, a fonte não é enviada ao contato.

## Troca do modelo de vetores (KB3, A29)

`POST /api/knowledge/bases/:id/reindex`, corpo `{ modelRef }`, com `knowledge:manage`, no
máximo uma por base a cada 24 horas. A tela mostra antes a estimativa de tokens e de custo.

1. A base vira `reindexing`, com `embedding_next_model_ref`.
2. O job `knowledge.reindex` preenche `embedding_next` em lotes, retomável (só os nulos).
3. Com todos preenchidos, uma transação troca: `embedding = embedding_next`, `model_ref` novo,
   `embedding_next = NULL`, e a base volta a `ready` com o modelo novo.
4. Durante a troca, a busca usa `embedding` e o modelo antigo. Documento novo recebe os dois
   vetores.
5. Cancelar limpa `embedding_next`. Falha repetida deixa a base como estava, com o aviso.

Uma busca nunca compara vetores de dois modelos: o filtro por `model_ref` garante.

**Como ficou (KB3, 2026-12-25):** além das duas rotas de escrita há `GET …/reindex` (`knowledge:manage`), com as
opções, a estimativa, o andamento e o desfecho; o limite de 24 h e o aviso de falha saem do `audit_log`
(`knowledge.reindex_started`, `_cancelled`, `_failed`, além de `knowledge.reindexed`). Detalhe:
`docs/context/tech/36-conhecimento.md`.

**Impacto no MCP: nenhum.** Trocar o modelo gasta, reprocessa a base inteira e é decisão de quem a gere: as três
rotas ficam na lista negra do núcleo de ferramentas, e o assistente continua só listando bases e buscando.

## Exclusão e LGPD

- **Excluir documento:** apaga os trechos (`CASCADE`) e o arquivo, este pela `deleteFile` do
  projeto, com o tratamento de falha que ela já tem. Trecho e vetor nunca sobrevivem ao
  documento, mesmo se o arquivo demorar a sair do armazenamento.
- **Excluir base:** tudo dela, do mesmo jeito. Base citada por versão ativa de agente pede
  confirmação com a lista dos agentes; depois de excluída, o agente roda sem ela, e a execução
  registra o aviso (a mesma regra da A7 para ferramenta ausente).
- **Excluir a organização:** `src/lib/lgpd/agent-data.ts` apaga as três tabelas de forma
  explícita. `anonymizeTenant` não apaga a organização (conferido), então o `CASCADE` não
  basta.
- **Exportação da organização:** lista de bases e de documentos, com os arquivos originais.
  Vetores não são exportados: são derivados.
- **Pedido de um titular:** o Bizu não sabe em que documento uma pessoa aparece. A tela de
  bases tem busca por texto exato nos trechos, para o controlador achar e excluir o documento.
  A busca é `POST`, com o texto no corpo: nome ou CPF de titular não vai para a URL.
  O guia de LGPD (`docs/context/lgpd.md`) passa a dizer isso.
- **Quem envia o conteúdo ao provedor:** o texto de cada trecho vai ao provedor de vetores na
  ingestão, e os trechos devolvidos vão ao provedor do modelo na resposta. O termo dos agentes
  e o do chat dizem isso. Base não exige `personal_data_enabled` (é conteúdo que a organização
  escolheu enviar), mas a varredura avisa.
- **Retenção:** documento não vence. Quem decide o que fica na base é a organização.

## Rotas

`requireAuth`, `requireTenant`, Zod em `src/lib/schemas/knowledge.ts`, `sameOrigin`,
`blockWhileImpersonating` nas mutações e na busca de titular. Com `KNOWLEDGE_ENABLED` diferente
de `true`, 404.

| Rota | Permissão | O que faz |
|---|---|---|
| `GET /api/knowledge/bases` | `knowledge:read` | Lista. **Na lista positiva de ferramentas** |
| `POST /api/knowledge/bases` | `knowledge:manage` | Cria; escolhe o modelo de vetores |
| `GET/PATCH/DELETE /api/knowledge/bases/:id` | `knowledge:read`; `knowledge:manage` | `audience = external` pede `confirmIdentity` e devolve os documentos sinalizados, que ficam fora da busca externa |
| `GET /api/knowledge/bases/:id/documents` | `knowledge:read` | Com estado e erro |
| `POST /api/knowledge/bases/:id/documents` | `knowledge:manage`, 20 por minuto | Arquivo ou texto |
| `GET /api/knowledge/documents/:id` | `knowledge:read` | Dados e os trechos, paginados |
| `GET /api/knowledge/documents/:id/file` | `knowledge:read` | O arquivo original |
| `POST /api/knowledge/documents/:id/retry`, `…/confirm-pii` | `knowledge:manage` | |
| `DELETE /api/knowledge/documents/:id` | `knowledge:manage` | Aberta em `read_only` |
| `POST /api/knowledge/bases/:id/find` | `knowledge:manage` | Busca por texto exato nos trechos (LGPD). Corpo `{ text }`, `Cache-Control: no-store`. Não altera nada; é `POST` para o texto não ir para a URL |
| `POST /api/knowledge/bases/:id/reindex`, `…/reindex/cancel` | `knowledge:manage` | KB3 |
| `GET /api/knowledge/search` | `knowledge:read`, 60 por minuto | **Na lista positiva de ferramentas** |
| `GET /api/knowledge/options` | `knowledge:manage` | Modelos de vetores disponíveis |

Permissões novas: `knowledge:read` (owner, admin e member) e `knowledge:manage` (owner e
admin). Auditoria: `knowledge.base_created`, `knowledge.base_updated`, `knowledge.base_deleted`,
`knowledge.document_added`, `knowledge.document_deleted`, `knowledge.reindexed`.

## Limites conhecidos desta versão

- Quem tem `knowledge:read` lê todas as bases da organização. Não há permissão por base.
- Documento não se atualiza sozinho: mudou o arquivo, envia de novo.
- Não há base da plataforma nem base compartilhada entre organizações.
- A qualidade da busca em português depende do modelo de vetores escolhido. A KB0 mede com os
  três caminhos, e a tela de base tem um campo "testar busca" para o owner ver o que volta.
