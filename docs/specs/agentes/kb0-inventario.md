# KB0: inventário do banco e dos vetores

- **Spec:** `spec-plano.md` ("O que a KB0 precisa provar") e `spec-conhecimento.md`. Sem código de
  produto.
- **Data:** 2026-12-24.
- **Onde foi medido:** Windows 11, Docker Desktop 29.8.2 (VM Linux, 24 vCPU, 15,6 GB), Node
  24.22.2. A spec fala em "VPS de referência", mas o projeto não define uma: usei o container
  limitado a **2 vCPU e 4 GB** como hipótese. **A máquina estava ocupada** (containers de outros
  projetos com até 300% de CPU), então os tempos valem como ordem de grandeza, não como número
  fino.
- **Nada do ambiente de desenvolvimento foi usado:** containers, volumes e banco próprios,
  removidos no fim.
- **Roteiro de qualidade** (itens 6, 7, 8 e 10): `proto/kb0/qualidade.mjs`, no branch local
  `proto/kb0`, que não é mesclado nem enviado.

## Recomendação sobre a PA15 (para a sessão principal revisar)

> **Decisão do proprietário, 2026-12-24: caminho C** (imagem própria, `postgres:16-alpine` com o
> pgvector compilado). A sessão principal, ao revisar, recomendou o C no lugar do A: o erro do A
> é silencioso e depende de um passo manual em todo volume existente. A PA15 do PRD foi revista.
> O texto abaixo é a recomendação de quem mediu, mantida como registro. Com o C, o `REINDEX` e a
> etiqueta com digest deixam de ser necessários; os itens 2 a 8 de "O que contraria a spec ou a
> completa" seguem à espera do proprietário.

> A spec pede um modelo mais forte (Opus) nesta decisão. O que segue é a recomendação de quem
> mediu, **não** uma decisão tomada.

**Ficar no Postgres 16 com `pgvector/pgvector:1.0.0-pg16-trixie`, fixada por digest.** A imagem
existe e serve. **Mas a troca não é só a imagem:** ela sai de Alpine (musl) para Debian (glibc), e
um volume que já tem dados **corrompe índices de texto sem nenhum aviso** até receber `REINDEX`.
A KB1 precisa entregar junto: `REINDEX` obrigatório no guia de atualização, extensão também no
`template1`, ajuste no `restore-test.sh` e no guia de restauração, e `shm_size`.

| Caminho | A favor | Contra |
|---|---|---|
| **A. 16 + imagem do pgvector** (recomendado) | Imagem publicada pelo projeto pgvector, sem build; mesma versão maior; conserto medido (`REINDEX`, 4 s na base de teste) | Passo manual obrigatório em todo volume existente; imagem de 679 MB contra 420 MB |
| B. Subir para a 17 (`pg_dump` e restauração) | Restaurar recria os índices: não há risco de ordenação esquecida | Mais trabalho para todo projeto derivado; a imagem continua Debian; nada no pgvector pede a 17 |
| C. Imagem própria: `postgres:16-alpine` + pgvector compilado | Não muda a ordenação: **sem `REINDEX`**; 420 MB; compilou e funcionou (193 s) | O template passa a manter um `Dockerfile` de banco; o serviço do CI precisa de um passo de build; atualizar o pgvector é com o projeto |

O caminho C merece ser pesado se o `REINDEX` obrigatório for considerado armadilha demais para
quem deriva o template.

A 1.0.0 saiu em 2026-12-08, 16 dias antes desta medida. A busca exata usa só o operador de
distância; se a sessão principal preferir uma versão com mais tempo de uso, existe
`0.8.7-pg16-trixie` (não testada aqui).

## Resumo por item

| # | Pergunta | Resposta | Medida principal |
|---|---|---|---|
| 1 | Imagem para o Postgres 16? | **Sim** | `1.0.0-pg16-trixie`: PG 16.16, glibc 2.41, `vector` 1.0.0, amd64 e arm64. Sem variante Alpine |
| 2 | `CREATE EXTENSION` em volume novo e existente? | **Sim, com superusuário** | `bizu_owner` recebe `permission denied`; volume existente exige passo manual **e `REINDEX`** |
| 3 | Drizzle 0.45.4 tem `vector`? | **Sim** | Migration gerada com `vector(1536)`; `<=>` sai parametrizado |
| 4 | Tempo da busca exata | **Bom para 20 mil; limite para 100 mil** | 2 vCPU: 0,3 s (20 mil) e 0,9 a 1,2 s (100 mil); com 4 buscas simultâneas de 100 mil, ~4,9 s |
| 5 | Biblioteca de PDF | **`unpdf` 3.1.0**, com vigia de memória | MIT, sem binário nativo; `terminate` para em menos de 100 ms; `resourceLimits` **não** limita a memória da descompressão |
| 6 | Vetores pelos três caminhos, com uso | **Medido só no OpenRouter** (2026-12-25) | 1.536 e tokens nos três modelos; OpenAI e Google diretos seguem sem chave. O OpenRouter **não** envia `dimensions` por `providerOptions` |
| 7 | Qualidade em português | **Medido no OpenRouter** (2026-12-25) | recall@6 de 29 ou 30 em 30 no corte 1.600/200; limiar sem perder certo de 0,42 a 0,69, conforme o modelo |
| 8 | 1.600 caracteres cabem? | **Sim em texto normal; pior caso do Google em aberto** | 593 tokens em prosa; até 3.200 em caracteres raros (tokenizador da OpenAI) |
| 9 | Backup e restauração | **O backup funciona; o `restore-test.sh` falha** | Correção testada: `template1` + filtrar um `COMMENT` |
| 10 | `halfvec` perde qualidade? | **Não** (vetores aleatórios e reais) | Mesmo recall e mesmo top-6 nos três modelos; tabela 58% menor |

## 1. Imagem do pgvector

- **Etiqueta:** `pgvector/pgvector:1.0.0-pg16-trixie`
- **Digest do índice:**
  `sha256:e6d8e5e37ceb25639628e11ca011b90ff6f2b7beb9c2698b2575f3b0038a4c30`
- `1.0.0-pg16` e `pg16` apontam hoje para a mesma imagem. Há também `1.0.0-pg16-bookworm`.
  Consulta à API do Docker Hub (`…/pgvector/pgvector/tags?name=pg16`); `name=alpine` devolve zero.
- **Fixar o codinome:** a 1.0.0 mudou o padrão das etiquetas para Trixie (CHANGELOG). `pg16` sem
  codinome pode trocar de glibc no futuro, com o mesmo problema do item 2.
- É publicada pelo projeto pgvector; não é uma "Docker Official Image". O `Dockerfile` dela parte
  de `postgres:16-trixie` e compila a extensão.

**O que o projeto usa hoje:** `postgres:16-alpine` em `docker-compose.yml`,
`docker/compose.prod.yml`, no serviço do CI (`.github/workflows/ci.yml`) e como base de
`docker/backup/Dockerfile`. O backup pode continuar como está: o cliente 16 em Alpine fez o dump
do servidor 16.16 em Debian (item 9).

**Banco e papéis na imagem nova** (volume novo, `init.sql` do projeto mais a extensão):
`bizu_owner` e `bizu_app` continuam `NOSUPERUSER`, `NOBYPASSRLS`; `npm run db:migrate` aplicou as
41 migrations (56 tabelas em `public`, 30 com RLS e `FORCE`, nenhuma sem `SELECT` para
`bizu_app`); `npm run jobs:install` instalou o pg-boss. Suíte de banco: ver
[abaixo](#suíte-de-banco-na-imagem-nova).

## 2. Extensão em volume novo e existente

### Volume novo

`init.sql` com a extensão no `template1` (antes do `CREATE DATABASE`) e no `bizu`:

```sql
\connect template1
CREATE EXTENSION IF NOT EXISTS vector;
\connect postgres
-- ... CREATE DATABASE bizu (já herda a extensão)
\connect bizu
CREATE EXTENSION IF NOT EXISTS vector;
```

O `template1` é o que faz a restauração funcionar (item 9). Testado em três formas, todas com a
extensão criada: init do compose de desenvolvimento, `init-prod.sh` com senhas do ambiente
(produção) e `psql` de fora contra um serviço sem init montado, rodado duas vezes (o que o CI
faz). **No CI só muda a linha da imagem**; o passo "Criar papéis do Postgres" já roda o `init.sql`.

### Volume que já existe: a troca preserva os dados, mas corrompe índices

Volume criado em `postgres:16-alpine`, migrations aplicadas, 26.400 linhas de mentira em `user`,
`organization` e `tag`, e o **mesmo volume** subido em `1.0.0-pg16-trixie`:

| Medida | Antes (Alpine) | Depois da troca | Depois do `REINDEX` |
|---|---|---|---|
| Servidor sobe | – | sim (o entrypoint ajusta o dono dos arquivos) | – |
| Aviso no log | – | **nenhum** | – |
| Índices corrompidos (`bt_index_check`) | 0 de 302 | **4** | 0 de 302 |
| E-mails que o índice não encontra | 0 | **20.937 de 26.400** | 0 |
| E-mails duplicados **aceitos** pelo índice único | 0 | **21.086 de 26.400** | 0 |

Índices corrompidos: `user_email_unique`, `organization_slug_unique`, `tag_platform_name_idx` (os
três com `item order invariant violated`) e `email_verification_issue_token_hash_unique`. Este
último vem da versão menor, e não da imagem: a 16.16 desligou a deduplicação para `bpchar`; a
coluna é `char(64)`, que as notas de versão dizem não correr risco, e o `REINDEX` limpa o aviso.

**Causa:** no musl, o texto é comparado por código do caractere; no glibc, `en_US.utf8` usa ordem
linguística. O banco criado no Alpine tem `datcollversion` nulo, por isso o Postgres não avisa, e
`ALTER DATABASE … REFRESH COLLATION VERSION` recusa (`invalid collation version change`).

**Efeito real:** login que não acha a conta e contas duplicadas. Se uma duplicata entrar antes do
`REINDEX`, o índice único deixa de poder ser recriado sem limpeza à mão (comportamento do
Postgres; não ensaiei esse conserto).

**Passo proposto para o guia de atualização** (o `REINDEX` e o `CREATE EXTENSION` foram testados;
a sequência de `compose` abaixo não foi ensaiada como um todo):

1. Parar `app` e `worker`. Fazer backup.
2. Trocar a imagem e subir só o `postgres`.
3. Antes de qualquer outra coisa, como superusuário, em `bizu`, `postgres` e `template1` (e em
   qualquer outro banco do servidor):

```sql
SET max_parallel_maintenance_workers = 0;  -- evita estourar /dev/shm (item 4)
REINDEX DATABASE bizu;                     -- repetir conectado em cada banco
```

4. `CREATE EXTENSION IF NOT EXISTS vector;` em `template1` e em `bizu`.
5. Migrations e subir o resto.

O desenvolvimento segue o mesmo roteiro, ou `docker compose down -v` para quem pode perder os
dados. Voltar para a imagem Alpine pede `REINDEX` de novo. Postgres gerenciado não muda de
ordenação por causa desta troca: só precisa oferecer a extensão.

## 3. Drizzle 0.45.4 e drizzle-kit 0.31.11

Schema descartável com `vector("embedding", { dimensions: 1536 })`, política igual à
`tenantPolicy()` e `enableRLS()`:

- `drizzle-kit generate` produziu `"embedding" vector(1536) NOT NULL`, a política, os índices e
  `ENABLE ROW LEVEL SECURITY`. O `FORCE ROW LEVEL SECURITY` e a conferência de `pg_extension`
  continuam escritos à mão na migration.
- `cosineDistance()` gera `"embedding" <=> $1 … order by "embedding" <=> $4 limit $5`; o `sql`
  escrito à mão com `${literal}::vector` também parametriza. Os dois devolveram o mesmo
  resultado. A leitura volta como `number[]`.
- Sem `app.tenant_id`, zero linhas.
- Dimensão errada e `NaN` são recusados pelo banco. **Vetor todo zero é aceito e dá distância
  `NaN`**: a KB1 deve recusar vetor zero ou não finito em `embedModel`.
- A mensagem de erro do Postgres traz o vetor inteiro (~14 mil caracteres): não registrar a
  mensagem crua.

Coluna por `customType` não é necessária.

## 4. Busca exata em volume

**Dados:** 200.000 trechos, vetores aleatórios de 1536, ~1.600 caracteres cada: uma organização
com 5 bases de 20.000 e outras 10 com 10.000 cada. RLS forçada, consulta como `bizu_app` dentro
de uma transação com `set_config`, índices da spec. Postgres padrão (`shared_buffers` 128 MB).

### Tamanho em disco

| Formato da coluna | Total (200 mil) | Por trecho | 20 mil trechos |
|---|---|---|---|
| `vector`, padrão (TOAST) | 1.990 MB | 10,4 KB | ~208 MB |
| `vector`, `STORAGE PLAIN` | 1.609 MB | 8,4 KB | ~169 MB |
| `halfvec`, padrão (TOAST) | 1.191 MB | 6,2 KB | ~124 MB |
| `halfvec`, `STORAGE PLAIN` | 828 MB | 4,3 KB | ~87 MB |

A spec estima ~150 MB para uma base cheia; no formato padrão são ~208 MB (o dobro do vetor durante
a troca de modelo).

### Tempo (mediana, `vector` padrão, SQL da spec)

| Cenário | Sem limite (24 vCPU) | 2 vCPU / 4 GB |
|---|---|---|
| 1 base, 20 mil | 308 ms | 309 a 380 ms |
| 5 bases, 100 mil | 662 ms | 894 a 1.180 ms |
| 1 base, 20 mil, só documentos sem dado pessoal (audiência externa) | 417 ms | não medido |
| Primeira consulta após reiniciar o Postgres, 20 mil / 100 mil | – | 505 / 815 ms (o cache do sistema não foi limpo) |

Acrescentar `AND tenant_id = …` à consulta **piora** o caso de 100 mil (1.431 ms sem limite,
1.710 ms com 2 vCPU): o plano deixa de ser paralelo. **O SQL da spec está certo como está.**

### Planos

- 20 mil: `Bitmap Index Scan` em (`tenant_id`, `base_id`), mesmo sem filtrar `tenant_id`, depois
  ordenação (254 ms de execução; ~8 páginas lidas por trecho por causa do TOAST).
- 100 mil: `Parallel Seq Scan`, 2 processos.
- Nenhum índice vetorial.

### Concorrência (`pgbench`, 2 vCPU / 4 GB, cache aquecido, 20 s por linha)

| Buscas simultâneas | `vector` 20 mil | `vector` 100 mil | `halfvec` PLAIN 20 mil | `halfvec` PLAIN 100 mil |
|---|---|---|---|---|
| 1 | 229 ms (4,4/s) | 780 ms (1,3/s) | 143 ms (7,0/s) | 492 ms (2,0/s) |
| 4 | 449 ms (8,9/s) | 4,9 s (0,8/s) | 218 ms (18,3/s) | 2,8 s (1,4/s) |
| 8 | 1,1 s (7,5/s) | 9,9 s (0,8/s) | 506 ms (15,8/s) | 4,8 s (1,7/s) |

### Leitura

- **A busca exata basta** para o teto de 20.000 por base. Índice aproximado não entra.
- **100.000 por consulta é o limite:** ~1 s sozinha, vários segundos quando algumas pessoas buscam
  juntas. É o caso do chat sem agente, que procura em todas as bases. Propostas, sem mudar o
  desenho: (a) teto de trechos somados por consulta, ou de bases por busca; (b) aceitar e medir
  em uso real.
- **Ganho barato, proposta para a KB1:** `ALTER TABLE knowledge_chunk ALTER COLUMN embedding SET
  STORAGE PLAIN` na migration: metade do tempo (20 mil: 155 ms; 100 mil: 486 ms) sem perder
  nada. **Só na coluna `embedding`:** com as duas colunas `PLAIN`, o `INSERT` falha
  (`row is too big: size 12328, maximum size 8160`). Com `embedding_next` no padrão, o pior caso
  (1.600 caracteres de 4 bytes e os dois vetores) gravou.
- **`/dev/shm`:** o `VACUUM` paralelo da tabela de 2 GB falhou com `could not resize shared memory
  segment … No space left on device` (padrão do Docker: 64 MB). Vale para qualquer tabela grande,
  com ou sem vetor. Proposta: `shm_size: 256mb` no serviço `postgres` dos dois composes.

## 5. Biblioteca de PDF

### Candidatas (metadados do npm e pacote instalado)

| Pacote | Licença | Binário nativo | Tamanho | Observação |
|---|---|---|---|---|
| **`unpdf` 3.1.0** | MIT (embute pdf.js 6.5.438, Apache-2.0; licenças de JBIG2, OpenJPEG, QCMS e Brotli em `dist/licenses`) | **nenhum** (0 arquivos `.node`; sem dependências) | 2,5 MB | Publicado em 2026-12-12; `npm audit` sem achados |
| `pdfjs-dist` 6.5.438 | Apache-2.0 | `@napi-rs/canvas` como opcional (instalado por padrão, ~27 MB) | 38 MB | |
| `pdf-parse` 2.4.5 | Apache-2.0 | `@napi-rs/canvas` obrigatório | 21 MB | Descartado |
| `pdf2json` 4.1.1 | Apache-2.0 | nenhum | 12 MB | Descartado: trava (abaixo) |

### Extração

PDFs gerados no teste, com fonte TrueType embutida e acentos (6 de 6 palavras de conferência nas
três bibliotecas). PDFs reais de editor de texto ou de digitalização **não** foram testados.

| Arquivo | `unpdf` | `pdfjs-dist` | `pdf2json` |
|---|---|---|---|
| 100 páginas (250 mil caracteres) | 0,3 s, 85 MB | 0,5 s, 109 MB | 1,5 s, 113 MB |
| 500 páginas (1,25 milhão) | 1,2 s, 118 MB | 1,4 s, 135 MB | 7,3 s, 200 MB |
| Só imagem | 0 caracteres (`NO_TEXT`) | idem | 46 caracteres |
| Com senha, truncado, lixo, vazio, não-PDF | erro claro em ≤ 110 ms | idem | erro em ≤ 100 ms |
| Ciclo na árvore de páginas (575 bytes) | erro em 59 ms | erro em 237 ms | **não termina em 90 s** |

(Memória = pico de RSS do processo inteiro.)

### Worker thread, `terminate` e memória

- `terminate` interrompeu a extração no meio em **18 a 91 ms**, nas três bibliotecas; o atraso do
  laço principal ficou entre 30 e 150 ms.
- `resourceLimits` só limita o **heap do V8**. A descompressão usa `ArrayBuffer`, fora dele:

| PDF | Tamanho do arquivo | Com `maxOldGenerationSizeMb: 256` |
|---|---|---|
| 200 MB de texto ao descomprimir | 611 KB | `ERR_WORKER_OUT_OF_MEMORY` aos 54 s, pico de 533 MB |
| 1 GB de espaços ao descomprimir | **1,04 MB** | **termina "com sucesso"** aos 54 s, pico de **2,2 GB** |

A razão é de ~1.028 para 1: um arquivo dentro do limite de 10 MB pode pedir ~10 GB. Processo
filho com `--max-old-space-size` também não limita (699 MB numa bomba de 300 MB).

- **O que funcionou:** a thread principal medindo o RSS a cada 25 ms e chamando `terminate` acima
  de um teto (+512 MB): encerrou aos 14 s com pico de 577 MB, e o RSS voltou a 86 MB. O PDF de
  500 páginas passou sem disparar.

**Recomendação:** `unpdf` em worker thread, com (1) tempo limite com `terminate`, (2) vigia de RSS,
(3) uma extração por vez em cada processo (o RSS é do processo todo), e (4) os PDFs desta seção em
`knowledge/extract.test.ts`. Com `JOBS_MODE=inline`, se o vigia parecer frágil, a alternativa é
processo filho vigiado pelo pai. **Ressalva à spec:** "com teto de memória" (`resourceLimits`) não
basta sozinho.

## 6. Vetores pelos três caminhos

**Não medido contra os provedores:** não há chave nenhuma no ambiente local (conferidos só os
nomes das variáveis; o repositório não tem `.env` nem `.env.local`).

**Medido sem rede**, com um `fetch` de mentira capturando o pedido (`ai` 7.1.20,
`@ai-sdk/openai` 4.0.144, `@ai-sdk/google` 4.0.149, `@openrouter/ai-sdk-provider` 3.1.0; versões
atuais do npm, que podem não ser as que a AC0 fixar):

| Caminho | Como sai o 1536 | Uso devolvido | Lote máximo |
|---|---|---|---|
| OpenAI direto | `providerOptions.openai.dimensions` | tokens | 2.048 |
| OpenRouter | **`providerOptions` é ignorado**; só por `extraBody: { dimensions: 1536 }` na criação do modelo | tokens, se a API devolver; senão `NaN` | não declarado |
| Google direto | `providerOptions.google.outputDimensionality` e `taskType` | **sempre `NaN`** | 100 |

- O catálogo público do OpenRouter (`/api/v1/embeddings/models`, sem chave) lista
  `openai/text-embedding-3-small` e `-3-large`, `google/gemini-embedding-001` e `-2`. A
  documentação da API aceita `dimensions`. **Não confirmado:** se o Gemini via OpenRouter respeita
  `dimensions`.
- `gemini-embedding-2` não aceita `taskType`; a documentação do Google pede prefixo no texto.

**Para a AC1/KB1:** `createEmbeddingModel` do OpenRouter precisa usar `extraBody`, e conferir o
tamanho do vetor devolvido antes de gravar.

## 7. Qualidade em português

**Medido em 2026-12-25 (KB2), só pelo OpenRouter.** Método: o `qualidade.mjs` do branch `proto/kb0`,
rodado de uma cópia fora do repositório (única mudança: imprimir as distâncias), com a chave lida só no
ambiente do processo. Textos inventados, 30 perguntas com trecho esperado, 8 sem resposta, 18 distratores,
dimensão 1.536; menos de US$ 0,01. O roteiro divide o texto por conta própria, parecido com o `chunk.ts`,
mas não igual. No corte do produto (1.600/200, 22 trechos), distância de cosseno:

| Modelo | recall@1 / @6 | Trecho certo: mediana / máx | Melhor trecho das 8 sem resposta | Limiar sem perder certo | Sem resposta que passam |
|---|---|---|---|---|---|
| `openai/text-embedding-3-small` | 20 / 29 | 0,519 / 0,677 | 0,511 a 0,846 | 0,687 | 5 de 8 |
| `google/gemini-embedding-001` | 20 / 30 | 0,347 / 0,414 | 0,361 a 0,524 | 0,424 | 5 de 8 |
| `google/gemini-embedding-2` | 21 / 29 | 0,346 / 0,430 | 0,318 a 0,521 | 0,440 | 5 de 8 |

- As duas distribuições **se sobrepõem** nos três: o limiar só corta o muito distante, não separa.
- **Uma constante não serve igual aos três.** A KB2 usa **0,69** (proposta, a confirmar): não perde certo
  em nenhum; no `text-embedding-3-small` barra 3 das 8 sem resposta, e nos Gemini não barra nenhuma. Um
  limiar por modelo pede coluna em `ai_model`: decisão à parte.
- Na tela (roteiro 12, `3-small`), um texto de horário de atendimento voltou numa pergunta sobre reembolso
  de viagem, com distância 0,66: abaixo do corte e sem relação com a pergunta.
- Trechos menores separam um pouco melhor (400/50: 2 de 8 sem resposta passam no `3-small`, com 0,555). O
  tamanho do trecho não mudou.
- Pior caso de 1.600 caracteres (item 8): `gemini-embedding-001` **corta em silêncio** em escrita rara
  (distância 0 entre finais diferentes); os outros dois não.

O roteiro está pronto e rodou em modo seco: 3 documentos inventados, 30 perguntas, 8 perguntas sem
resposta, 18 trechos de distração, cortes 1.600/200, 800/100 e 400/50, `vector` e `halfvec`,
limiar sugerido e o pior caso do item 8. Cobre os três caminhos (seis modelos). Depois de pôr as
chaves num arquivo **fora do git** (nomes: `AI_OPENROUTER_API_KEY`, `AI_OPENAI_API_KEY`,
`AI_GOOGLE_API_KEY`; só as que houver), com a árvore do worktree ou do clone limpa:

```powershell
git switch proto/kb0
```

```powershell
node "--env-file=$env:USERPROFILE\kb0.env" proto/kb0/qualidade.mjs
```

```powershell
git switch -
```

A spec fala em "3 documentos reais": o roteiro usa textos de mentira, por decisão desta fase.
Trocar pelo material real é editar a constante `DOCS` e as perguntas.

## 8. 1.600 caracteres e o limite de entrada

Contagem com o tokenizador `cl100k_base` (o dos modelos `text-embedding-3`):

| Conteúdo de 1.600 caracteres | Tokens |
|---|---|
| Prosa em português | 593 |
| CSV com números | 938 |
| JSON compacto | 1.147 |
| Hexadecimal | 1.361 |
| Emoji composto | 2.533 |
| Caracteres raros (hieróglifos) | 3.200 |

- OpenAI (limite ~8.192): cabe em qualquer caso medido.
- `gemini-embedding-001` (2.048, pela documentação do Google): texto normal cabe; emoji e escrita
  rara podem passar. **Não medido:** o tokenizador do Gemini é outro, e o catálogo do OpenRouter
  anuncia 20.000 para o mesmo modelo, o que não bate. O roteiro detecta corte silencioso.
- `gemini-embedding-2`: 8.192.

Não há motivo para reduzir o trecho antes da medida.

## 9. Backup e restauração

Testado com `docker/backup/` como está no repositório (imagem construída dele), sobre o banco com
a extensão e uma `knowledge_chunk` de 2.000 linhas:

- `backup.sh once` como `bizu_backup`: **funciona** e leva extensão, tabela, índices, RLS,
  política e dados.
- `restore-test.sh` como está: **falha** (`permission denied to create extension "vector"`, e
  depois a tabela inteira). A extensão não é `trusted`: só superusuário cria.

| Tentativa de restauração | Resultado |
|---|---|
| Extensão no `template1` | 1 erro (`must be owner of extension vector`, do `COMMENT`), saída 1 |
| `template1` + tirar `COMMENT - EXTENSION` da lista do `pg_restore` | **ok**: 57 tabelas, 26.400 usuários, 41 migrations, acesso do `bizu_app` |
| Restauração manual como `bizu_owner`, extensão criada antes pelo superusuário, lista filtrada | **ok**; busca por distância e RLS funcionando como `bizu_app` |

**Proposta para a KB1:**

1. `init.sql` cria a extensão no `template1` (item 2); em volume existente, passo manual.
2. `restore-test.sh`: a linha que já filtra `DEFAULT ACL` passa a filtrar também
   `COMMENT - EXTENSION`:
   `grep -v -e ' DEFAULT ACL ' -e ' COMMENT - EXTENSION '`.
3. Guia de restauração (`tech/14-deploy.md`): `createdb` (já herda do `template1`) e
   `pg_restore` com a mesma lista filtrada.

**Atenção:** a falha aparece assim que a extensão existir no banco, mesmo sem o módulo
`knowledge` ligado.

## 10. `halfvec`

- Tamanho: valor de 3.080 bytes contra 6.152; tabela de 828 a 1.191 MB contra 1.609 a 1.990 MB
  (item 4).
- Tempo, 2 vCPU: 20 mil, 183 ms (TOAST) e 166 ms (`PLAIN`) contra 309 ms; 100 mil, 833 e 304 ms
  contra 894 ms.
- Qualidade: recall@6 contra `vector` = **100%** em 30 consultas aleatórias, em 20 mil e em 100
  mil. Vetores aleatórios não representam texto.

**Fica `vector`** até o roteiro rodar com vetores reais (ele mede os dois). **Decidir antes da
KB1:** trocar o tipo depois reescreve a tabela.

## Suíte de banco na imagem nova

`npx vitest run --config vitest.db.config.ts` contra a `1.0.0-pg16-trixie` (volume novo, `init.sql`
com a extensão, migrations e pg-boss):

| Corrida | Tempo limite | Arquivos | Testes | Duração |
|---|---|---|---|---|
| 1 | padrão do projeto | 7 falharam | 16 falharam, 1.670 passaram, 587 pulados | 31 min |
| 2 (container recriado) | `--testTimeout=120000 --hookTimeout=120000` | **83 de 83 passaram** | **2.273 de 2.273 passaram** | 26 min |

As falhas vistas na primeira corrida eram estouro do limite de 20 s, com a máquina ocupada; a
segunda, só com o limite maior, passou inteira. A duração **não** serve para comparar as imagens:
não houve corrida de controle na Alpine nas mesmas condições.

## O que contraria a spec ou a completa

**Aceito pelo proprietário:** a linha 1 pelo caminho C (PA15, imagem própria sobre Alpine, sem
`REINDEX`), em 2026-12-24; as linhas 2 a 8, em 2026-12-25. Estão em `spec-conhecimento.md`,
marcadas **(KB0)**, e entram na KB1.

| # | A spec diz | O medido | Proposta |
|---|---|---|---|
| 1 | "Ficar na 16 e trocar só a imagem" | A troca muda a ordenação e corrompe índices em volume existente | `REINDEX` obrigatório no guia, ou o caminho C |
| 2 | Extensão no `init.sql` | No `bizu` só, a restauração falha | Também no `template1`; ajustar `restore-test.sh` e o guia |
| 3 | Extração com "teto de memória" (`resourceLimits`) | Não limita a descompressão | Vigia de RSS |
| 4 | Base cheia ~150 MB | ~208 MB no formato padrão | `STORAGE PLAIN` na coluna `embedding` (~169 MB) |
| 5 | 100 mil trechos (KB0, item 4) | ~1 s sozinha; segundos com concorrência | Teto de trechos por consulta, ou aceitar |
| 6 | `dimensions` na geração 3 da OpenAI | Pelo OpenRouter, só com `extraBody` | Anotar na costura com o chat |
| 7 | – | `/dev/shm` de 64 MB estoura em manutenção de tabela grande | `shm_size: 256mb` |
| 8 | – | Vetor zero dá distância `NaN` | Recusar em `embedModel` |

## Sem medir

- Itens 6 e 7 pela OpenAI e pelo Google diretos (sem chave).
- Tokens do Gemini no pior caso (item 8).
- Tempo numa VPS de verdade: simulada com limite de container, em máquina ocupada.
- PDFs reais (editor de texto, digitalizados, formulários).
- A sequência completa de atualização pelo `docker compose` em um projeto derivado.

## Textos para a sessão principal aplicar

**Não aplicados.** Em `docs/context/status.md`, no item dos agentes, no lugar da menção à KB0 em
"Pendente":

> **KB0 feita** (2026-12-24, `docs/specs/agentes/kb0-inventario.md`): existe
> `pgvector/pgvector:1.0.0-pg16-trixie`, e a busca exata atende 20.000 trechos por base. A troca
> da imagem Alpine pela Debian **exige `REINDEX`** em volume existente, extensão também no
> `template1`, ajuste no `restore-test.sh` e `shm_size`. PDF: `unpdf`, com vigia de memória.
> **Sem medir:** qualidade em português e vetores pelos provedores (faltam chaves; roteiro no
> branch local `proto/kb0`). PA15 com recomendação pendente de revisão.

Fora do `status.md`, se a sessão principal aceitar: atualizar em `spec-conhecimento.md` o trecho
"Banco: pgvector (KB0)" (imagem confirmada, `REINDEX`, `template1`) e, em `spec-referencias.md`, a
linha "Imagem para Postgres 16 na 1.0.0: não conferido".
