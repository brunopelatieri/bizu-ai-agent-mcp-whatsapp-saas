# SPEC, parte 2: orçamento, medidor e medição contínua

- **Índice:** `spec.md`.

## A régua

- **Unidade dos tetos:** byte UTF-8, com o arquivo normalizado para fim de linha LF. É o que o
  Git guarda e o que o CI lê. No checkout Windows com `core.autocrlf=true` o arquivo em disco
  tem um byte a mais por linha; o medidor desconta.
- **Token:** bytes ÷ 3,5, arredondado, só para exibir. É estimativa conservadora para português com
  acento e nomes de código. O tokenizador real não foi consultado.
- **Calibração:** a cada medição registrada, alguém roda `/context all` no Claude Code em uma
  sessão nova e anota quantos tokens a seção de arquivos de memória mostra. A razão entre os
  bytes dos arquivos que essa seção lista (`CLAUDE.md` e o que ele importa, sem as skills) e
  esse número vai para o registro. Se ela se afastar de 3,5 em mais de 20%, o
  ajuste final (CT-F) corrige a constante. Os tetos não mudam: são em bytes.

## Como o Claude Code carrega (o que a conta assume)

Lido na documentação em 2026-12-24 (`spec-referencias.md`):

| Peça | Quando entra no contexto |
|---|---|
| `CLAUDE.md` e o que ele importa com `@` | Toda sessão, inteiro. Importar organiza, não economiza |
| Rule sem `paths:` | Toda sessão |
| Rule com `paths:` | Quando o agente lê, cria ou edita um arquivo que casa. Sai na compactação e volta sob demanda |
| Skill | Nome e descrição, sempre. O corpo, quando a skill é chamada, e fica na conversa |
| Subagente | Carrega `CLAUDE.md` e rules no próprio contexto (os de busca e de plano embutidos pulam o `CLAUDE.md`) |

Consequência: o fixo é pago por sessão e de novo por subagente; a rule é paga por arquivo
tocado e de novo depois de cada compactação.

## Linha de base

Commit `9fd57c4`, 2026-12-24, bytes com LF.

### Fixo (toda sessão)

| Arquivo | Bytes | Tokens |
|---|---|---|
| `CLAUDE.md` (96 linhas) | 5.093 | 1.455 |
| `docs/context/INDEX.md` (51 linhas, importado) | 11.620 | 3.320 |
| Nome e descrição das dez skills | 917 | 262 |
| Rules sem `paths:` | 0 | 0 |
| **Total** | **17.630** | **5.037** |

Não entram na conta, porque não são do repositório: o prompt do próprio Claude Code, as
ferramentas e conectores MCP de quem desenvolve, a memória automática da máquina e o
`~/.claude/CLAUDE.md` pessoal. O `/context` mostra esses; o medidor, não.

O `INDEX.md` por dentro: 38 linhas de tabela, mediana de 130 bytes. Quinze passam de 200 bytes
e somam 9.307; dez passam de 300 e somam 8.070, que são 72% da tabela. As seis maiores: 1.464
(caixa de entrada), 1.251 (telefone), 1.168 (importação), 1.098 (agentes), 821 (chat) e 727
(retenção).

As descrições das skills: mediana de 63 bytes; duas passam de 100 (`ctx-canais`, 125, e
`ctx-inbox`, 184).

### Por caminho (rules)

| Rule | Bytes | Frontmatter | Corpo | Entradas em `paths:` | Maior linha |
|---|---|---|---|---|---|
| `inbox` | 12.290 | 365 | 11.925 | 12 | 1.563 |
| `auth` | 8.122 | 994 | 7.128 | 32 | 932 |
| `banco-drizzle` | 7.412 | 72 | 7.340 | 3 | 1.284 |
| `api-hono` | 6.680 | 203 | 6.477 | 8 | 682 |
| `dashboard` | 5.555 | 1.006 | 4.549 | 30 | 744 |
| `canais` | 3.677 | 433 | 3.244 | 13 | 573 |
| `infra-deploy` | 3.122 | 248 | 2.874 | 10 | 340 |
| `lgpd-arquivos` | 2.972 | 394 | 2.578 | 15 | 652 |
| `site-publico` | 1.390 | 508 | 882 | 15 | 216 |
| `rotas-ssr` | 998 | 166 | 832 | 6 | 100 |
| `ui-tema` | 694 | 224 | 470 | 8 | 96 |
| **Total** | **52.912** | 4.613 | 48.299 | 152 | |

Nenhuma tem mais de 33 linhas não vazias no corpo: todas cumprem "até 40 linhas", e cinco
passam de 4.000 bytes.

### Carga de rules por arquivo

Para cada um dos 1.203 arquivos versionados, a soma das rules cujo `paths:` casa com ele. Dos
777 arquivos de `src/`, 594 casam com alguma rule. As combinações acima de 10.000 bytes:

| Rules carregadas juntas | Bytes | Tokens | Arquivos | Exemplo |
|---|---|---|---|---|
| `banco-drizzle` + `inbox` | 19.702 | 5.629 | 1 | `src/db/schema/inbox.ts` |
| `api-hono` + `inbox` | 18.970 | 5.420 | 8 | `src/api/admin-inbox.ts` |
| `api-hono` + `auth` + `lgpd-arquivos` | 17.774 | 5.078 | 2 | `src/lib/lgpd/consent.ts` |
| `auth` + `dashboard` + `lgpd-arquivos` | 16.649 | 4.757 | 1 | `src/lib/profile/avatar-crop.ts` |
| `auth` + `banco-drizzle` | 15.534 | 4.438 | 2 | `src/db/schema/auth.ts` |
| `api-hono` + `auth` | 14.802 | 4.229 | 10 | `src/api/auth-ext.ts` |
| `auth` + `dashboard` | 13.677 | 3.908 | 10 | `src/components/auth/can.tsx` |
| `auth` + `lgpd-arquivos` + `site-publico` | 12.484 | 3.567 | 6 | `src/lib/legal/documents.server.ts` |
| `inbox` | 12.290 | 3.511 | 70 | `src/lib/inbox/send.ts` |
| `auth` + `lgpd-arquivos` | 11.094 | 3.170 | 2 | `src/lib/profile/avatar-crop.test.ts` |
| `banco-drizzle` + `canais` | 11.089 | 3.168 | 1 | `src/db/schema/channels.ts` |
| `banco-drizzle` + `lgpd-arquivos` | 10.384 | 2.967 | 2 | `src/db/schema/files.ts` |
| `api-hono` + `canais` | 10.357 | 2.959 | 5 | `src/api/admin-channel-events.ts` |
| `canais` + `dashboard` + `rotas-ssr` | 10.230 | 2.923 | 2 | `src/routes/admin/channels.tsx` |

Arquivos com carga acima de 9.000 bytes: 141. Acima de 8.000: 195. Acima de 4.000: 539.

Arquivos que casam com mais de uma rule de domínio, sem contar as de camada (`api-hono`,
`rotas-ssr`, `banco-drizzle` e `ui-tema`): 26. Os pares: `auth` com `dashboard` (10), `auth` com
`lgpd-arquivos` e `site-publico` (6), `auth` com `lgpd-arquivos` (4), `infra-deploy` com
`lgpd-arquivos` (3), `canais` com `dashboard` (2) e `auth` com `dashboard` e `lgpd-arquivos` (1).

Um glob não casa com arquivo nenhum: `src/routes/admin*.tsx` (rule `dashboard`). As rotas do
admin ficam em `src/routes/admin/`, que outra entrada da mesma rule já cobre.

### Sob demanda

`docs/context/**`: 41 arquivos, 563.896 bytes. Os maiores:

| Arquivo | Bytes | Tokens se lido inteiro |
|---|---|---|
| `tech/30-caixa-de-entrada.md` | 80.939 | 23.125 |
| `tech/28-crm-cadastro.md` | 68.726 | 19.636 |
| `status.md` | 45.228 | 12.922 |
| `tech/08-auth.md` | 27.445 | 7.841 |
| `tech/29-canais-whatsapp.md` | 26.344 | 7.527 |

Corpo das dez skills, somado: 3.778 bytes; o maior, 710 (`ctx-inbox`).

### Só no Cursor

Duas rules com `alwaysApply: true`, que não existem em `.claude/rules/`:
`ai-context-governance.mdc` (1.762 bytes) e `karpathy-guidelines.mdc` (2.638). As outras onze
`.mdc` têm par em `.claude/rules/`, com tamanhos diferentes em alguns bytes. A diferença de
conteúdo entre os pares não foi lida linha a linha; a CT3 lista e resolve.

## Tetos

Os números moram em `docs/context/orcamento.json`. Esta tabela é o valor inicial proposto.

| # | Medida | Teto | Modo final | Hoje | Motivo do número |
|---|---|---|---|---|---|
| T1 | Fixo: `CLAUDE.md`, o que ele importa, rules sem `paths:`, nome e descrição das skills | 12.000 bytes | falha | 17.630 | É a meta que já existia (3 mil tokens × 4 bytes). A projeção depois dos cortes e dos itens 1 a 3 é 11.400, com folga de 5% |
| T2 | Rule sem `paths:` | 0 | falha | 0 | Rule sem caminho é `CLAUDE.md` com outro nome. O que vale sempre mora no `CLAUDE.md` |
| T3 | Linha de tabela do `INDEX.md` | 200 bytes | falha | 15 acima | Cabem a tarefa e dois arquivos. 23 das 38 linhas já cumprem; a mediana é 130 |
| T4 | Descrição de skill | 130 bytes | falha | 1 acima (184) | O dobro da mediana de hoje (63). Cabe "Use ao planejar..." e cinco termos |
| T5 | Corpo de rule | 4.000 bytes | falha | 5 acima | "Até 40 linhas" a 100 bytes por linha, que é a largura de linha do repositório |
| T6 | Carga de rules por arquivo versionado | 9.000 bytes | falha | 141 arquivos acima | Duas rules cheias (8.000 de corpo) e 1.000 para os dois frontmatters: a do domínio e uma de camada. Frontmatter maior tira espaço do corpo |
| T7 | Entrada de `paths:` que não casa com arquivo versionado | 0 | falha | 1 | Glob morto é rule que nunca carrega ou que sobrou de código removido |
| T8 | Linha do `INDEX.md` que aponta para arquivo que não existe | 0 | falha | 0 | O roteador não pode mandar para lugar nenhum |
| T9 | Caminho de código (`src/...`) no `INDEX.md` que não seja um `.md` | 0 | falha | 35, em 10 linhas | Path de código mora na rule e no cabeçalho do arquivo de domínio |
| T10 | Arquivo de `docs/context/` acima de 30.000 bytes sem a seção "Mapa do arquivo" | 0 | falha | 3 | 30.000 bytes são 8.600 tokens, mais que o dobro do fixo. O NexWei usa o mesmo corte |
| T11 | `docs/context/status.md` | 15.000 bytes | falha | 45.228 | É lido no começo de quase toda sessão de feature. 15.000 comportam a tabela de fases e uma linha por programa |
| T12 | Partilha do fixo: `CLAUDE.md` 5.400, `INDEX.md` 5.200, skills 1.400 | | aviso | 5.093 / 11.620 / 917 | Soma 12.000. Indica quem está comendo a folga, sem travar |
| T13 | Corpo de skill | 1.500 bytes | aviso | Maior: 710 | O corpo fica na conversa depois de chamado. Cabe um roteiro de seis passos |
| T14 | Item (linha de lista) de rule | 400 bytes | aviso | Maior: 1.563 | Quatro linhas de 100 colunas. Acima disso o item explica em vez de restringir |
| T15 | Entradas em `paths:` por rule | 16 | aviso | `auth` 32, `dashboard` 30 | Lista longa de arquivos soltos indica dois domínios na mesma rule ou glob que faltou |
| T16 | Arquivo de `docs/context/` acima de 60.000 bytes | 0 | aviso | 2 | Recomendação de dividir por subtema |
| T17 | Rules do Cursor escritas à mão com `alwaysApply: true`, somadas | 3.000 bytes | aviso | 4.400 | Uma de governança (até 1.800) e uma de conduta (até 1.200, PX5) |
| T18 | Arquivo que casa com mais de uma rule de domínio (as de camada ficam em `camadas`, no `orcamento.json`) | 0 | falha | 26 | Um arquivo, um dono (RF-07). Duas rules de domínio no mesmo arquivo são a mesma fronteira escrita duas vezes |

### Projeção do fixo (estimativa, não medição)

| Momento | `CLAUDE.md` | `INDEX.md` | Skills | Total |
|---|---|---|---|---|
| Hoje (`9fd57c4`) | 5.093 | 11.620 | 917 | 17.630 |
| Depois da CT2 (cortes) | cerca de 4.420 | cerca de 4.220 | cerca de 960 (com a `ctx-cadastro`) | cerca de 9.600 |
| Depois dos itens 1 a 3 | cerca de 5.320 (seis regras novas de até 150 bytes) | cerca de 4.720 (três linhas de planejamento viram seis: uma do MCP, duas do chat e três dos agentes, uma por fatia) | cerca de 1.360 (quatro skills novas) | cerca de 11.400 |

### Quando estoura

O `context:check` falha e diz o arquivo, a medida, o teto e o excesso. As saídas, nesta ordem:

1. **Mover:** o que é explicação, lista de arquivos ou história vai para o arquivo de domínio.
2. **Dividir:** a rule que cobre dois subdomínios vira duas, com `paths:` mais estreitos.
3. **Subir o teto:** editar o número e o `motivo` no `orcamento.json` e acrescentar uma linha em
   `contexto-medicoes.md`. Fica visível no diff, e o `CODEOWNERS` decide quem aprova.

Não existe exceção por arquivo nem comentário que desliga a conferência.

## O medidor

### `docs/context/orcamento.json`

```json
{
  "bytesPorToken": 3.5,
  "fixo": {
    "arquivos": ["CLAUDE.md"],
    "teto": 12000,
    "modo": "aviso",
    "motivo": "Meta anterior (3 mil tokens x 4 bytes). Projeção com os itens 1 a 3: 11.400."
  },
  "indexLinha": { "teto": 200, "modo": "aviso", "motivo": "..." },
  "ruleCorpo": { "teto": 4000, "modo": "aviso", "motivo": "..." }
}
```

- Uma chave por teto da tabela, com `teto`, `modo` (`aviso` ou `falha`) e `motivo` (texto
  obrigatório; chave sem `motivo` é erro do próprio medidor).
- `fixo.arquivos` lista os pontos de entrada. Os imports com `@` são seguidos pelo script (até
  quatro saltos, o limite da documentação), então o `INDEX.md` entra sem ser citado.
- `camadas` lista as rules de camada, que podem casar por cima da rule de domínio (T18).
- Chave desconhecida é erro. O derivado não ganha teto novo sem mexer no script.

### `scripts/context-budget.mjs`

- Node puro: `node:fs`, `node:path` e `node:child_process` (só para listar arquivos pelo Git).
  Sem rede.
- **O que é medido:** os arquivos rastreados e os novos não ignorados que existem em disco
  (`git ls-files -co --exclude-standard`, filtrado por existência). Arquivo apagado sem
  `git rm` já conta como removido, e rule ou código novo conta antes do commit. Onde esta SPEC
  diz "arquivo versionado", é esse conjunto.
- `npm run context:budget`: imprime o relatório (fixo, rules, carga por arquivo com as dez
  maiores combinações, índice, sob demanda, Cursor) e os avisos. Sai com 0.
- `npm run context:check`: o mesmo, e sai com 1 se algum teto em modo `falha` estourar.
- `--json`: a mesma medição em JSON, para colar no registro.
- `--root <pasta>`: mede outra árvore. É o que os testes usam.
- Funções puras exportadas (medir arquivo, ler frontmatter, casar glob, seguir import, avaliar
  tetos), para o teste importar.
- O casamento de glob cobre o que o projeto usa: `**`, `*` e nome literal. Chaves `{a,b}` são
  expandidas. Sintaxe fora disso é erro, não suposição.
- Alvo de tamanho: até 250 linhas. Se passar, é sinal de que está medindo demais.

### Testes (`src/lib/contexto/context-budget.test.ts`)

Com árvores de exemplo em uma pasta temporária:

| Caso | Espera |
|---|---|
| Arquivo com CRLF e o mesmo com LF | Mesmos bytes |
| `CLAUDE.md` que importa um arquivo que importa outro | Os três somados no fixo |
| Rule sem `paths:` | Entra no fixo e viola T2 |
| Linha de índice com 201 bytes | Viola T3 e aponta a linha |
| Dois globs que casam com o mesmo arquivo | Carga somada em T6 |
| `pasta/**` e um arquivo dois níveis abaixo da pasta | Casa: o `**` atravessa pastas |
| Glob sem arquivo | Viola T7 |
| Arquivo apagado do disco e ainda rastreado | Não conta; o glob que só casava com ele viola T7 |
| Arquivo que casa com duas rules de domínio | Viola T18; com uma delas em `camadas`, não |
| Arquivo de 30.001 bytes sem "Mapa do arquivo" e outro com | Só o primeiro viola T10 |
| Teto em `aviso` estourado | Relata e sai com 0 |
| Chave sem `motivo` | Erro do medidor |
| A árvore real do repositório | `context:check` passa (trava o `main`) |

### CI

No job `check` de `.github/workflows/ci.yml`, depois de `npm run lint`:

```yaml
      - run: npm run context:check
      - run: npm run rules:check
```

Sem banco e sem build. O teste "a árvore real passa" já roda dentro de `npm test`; a linha
própria existe para a falha aparecer com nome próprio no log.

### A skill `context-budget`

Passa a ter três passos: rodar `npm run context:budget`, ler o relatório e sugerir cortes na
ordem de "Quando estoura". Não soma nada à mão e não altera arquivo sem pedido.

## Medição contínua

### O registro (`docs/context/contexto-medicoes.md`)

Uma linha por medição. Não é carregado por padrão; o índice não aponta para ele (quem precisa
chega pelo `ai-engineering.md`).

| Data | Commit | Momento | Fixo | Maior rule (corpo) | Maior carga | `INDEX.md` | `status.md` | Tokens reais do fixo (`/context`) | Peso de produto | Decisão |
|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-24 | `9fd57c4` | Linha de base | 17.630 | 11.925 | 19.702 | 11.620 | 45.228 | não medido | não existe | – |

### Quando medir

| Momento | O que entra de novo | O que se olha |
|---|---|---|
| CT1 | O medidor | Os números batem com esta linha de base, mais o que esta sessão acrescentou: 139 bytes no índice e 978 no `status.md`. Primeira calibração com o `/context` |
| CT2, CT4, CT5 | Os cortes | Cada teto cumprido vira `falha` |
| **CT-M1**, fim do item 1 (MCP) | Rules `mcp` e `ferramentas`, skill `ctx-mcp`, `tech/31` (e `32`, se ele for dividido), três regras no `CLAUDE.md` | Fixo, cargas novas. **Produto:** o peso do `tools/list` por conjunto, lido do teste `src/lib/tools/registry.test.ts` |
| **CT-M2**, fim do item 2 (chat) | Rules `ia-modelos` e `ai-chat`, skill `ctx-ai-chat`, `tech/33` e `34`, três regras no `CLAUDE.md` | Idem. **Produto:** o tamanho das instruções fixas do chat (`src/lib/ai/base-instructions.ts`) e o das ferramentas por pedido |
| **CT-M3**, fim do item 3 (agentes) | Rules `agentes`, `conhecimento` e `ajuste-agentes`, skills `ctx-agentes` e `ctx-conhecimento`, `tech/35` e `36` | Idem. **Produto:** o peso de contexto de cada agente do catálogo e de cada modelo da plataforma, como o playground mostra |
| **CT-F**, ajuste final | Nada | As quatro medições lado a lado. Teto que nunca foi encostado desce; teto que precisou subir duas vezes é revisto na moradia, não no número |

Entre as medições registradas, o `context:check` do CI segura cada fase: nenhuma fase dos
itens 1 a 3 fecha com rule, skill ou linha de índice acima do teto.

### O peso de contexto do agente (playground)

A spec dos agentes decide que o playground mostra o peso estimado de instruções, exemplos e
descrições de ferramentas, pela régua do núcleo. O que este item acrescenta:

1. **A mesma constante.** Quando `src/lib/tools/` existir, um teste em `src/lib/contexto/`
   compara a constante de lá com `bytesPorToken` do `orcamento.json`. Se o derivado remover o
   medidor, o teste sai junto e o produto não é afetado.
2. **O registro.** Na CT-M3, o peso de cada agente do catálogo entra na coluna "Peso de
   produto". É a primeira vez que o número existe.
3. **O retorno.** Este item não fixa teto para agente. Se a medição mostrar um padrão (por
   exemplo, descrições de ferramentas dominando o peso), a recomendação volta para a spec dona
   do teto: a dos agentes (lista da AG0, item 6) ou a do MCP ("Peso da lista de ferramentas").

A diferença entre os dois mundos fica escrita no `ai-engineering.md`: o orçamento de
**desenvolvimento** (o que o agente de código carrega do repositório) é deste item; o de
**produção** (o que o Bizu manda ao modelo em nome de um usuário) é das specs dos itens 1 a 3.
A régua é uma só.
