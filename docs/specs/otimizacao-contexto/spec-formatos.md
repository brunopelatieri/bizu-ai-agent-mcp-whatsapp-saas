# SPEC, parte 3: onde cada informação mora, cortes e formatos

- **Índice:** `spec.md`. Os tetos citados (T1 a T18) estão em `spec-orcamento.md`.

## Onde cada informação mora

Uma fonte por fato. Quem não é dono aponta; não repete.

| Informação | Dono | Carrega | Não entra aqui |
|---|---|---|---|
| O que o projeto é, as regras que nunca se quebram (uma linha cada) e como achar contexto | `CLAUDE.md` | Sempre | Motivo e detalhe da regra (`core.md`, arquivo de domínio); estado; passo a passo |
| Tarefa → arquivo a ler | `docs/context/INDEX.md` | Sempre | Caminho de código, nome de função, tabela ou variável, estado, fase |
| Arquitetura, regra de decisão com o motivo, níveis de contexto, como atualizar o contexto | `docs/context/core.md` | Sob demanda | Repetição literal do `CLAUDE.md` |
| Método: fluxo, técnicas de economia, escolha de modelo, como adaptar | `docs/context/ai-engineering.md` | Sob demanda | Números do orçamento |
| Tetos e seus motivos | `docs/context/orcamento.json` | Pelo script | – |
| Medições | `docs/context/contexto-medicoes.md` | Sob demanda | – |
| Como o domínio funciona: arquivos, tabelas, rotas, pegadinhas, limites conhecidos | `docs/context/tech/NN-<domínio>.md` | Sob demanda, por seção | Intenção da feature (spec); estado de fase (`status.md`) |
| O que não quebrar ao editar o código do domínio | `.claude/rules/<domínio>.md` | Por caminho | Como funciona, história, o que o `CLAUDE.md` já diz |
| Em que ordem ler para planejar no domínio | `.claude/skills/ctx-<domínio>/` | Descrição sempre; corpo ao chamar | Regras do domínio |
| Intenção, decisões e plano de uma feature | `docs/specs/<feature>/` | Só a feature em andamento | Estado atual do código depois de entregue |
| O que está pronto, em andamento e pendente | `docs/context/status.md` | Sob demanda | Narrativa de fase concluída (`status-historico.md`) |
| Passo a passo de tarefa repetida | `docs/context/receitas.md` | Sob demanda | – |
| Variável de ambiente | `.env.example` e `tech/14-deploy.md` | Sob demanda | – |
| Rules do Cursor | Geradas de `.claude/rules/` | Pelo Cursor | Edição à mão, fora das exceções |

Repetições conferidas hoje, como exemplo do que a tabela resolve:

- "Não reintroduzir `src/App.tsx`..." está no `CLAUDE.md`, em `core.md` ("Regras de Decisão")
  e na rule `rotas-ssr`.
- "Nenhum token é consumido em GET" está no `CLAUDE.md`, em `core.md`, na rule `rotas-ssr` e em
  `ai-context-governance.mdc`.
- A skill `ctx-inbox` traz um bloco "Lembre:" com seis restrições; três delas foram conferidas na
  rule `inbox`, palavra por palavra em outro arranjo.
- O `CLAUDE.md` diz qual é a feature em andamento (`docs/specs/saas-foundation/`). Isso é
  estado, e o dono do estado é o `status.md`. Se a frase está defasada não é assunto desta
  spec; o lugar dela é.

## Cortes propostos e ganho estimado

Bytes com LF, sobre o commit `9fd57c4`. "Estimado" quer dizer: o texto novo foi escrito e
medido aqui, mas não aplicado.

### No fixo (toda sessão e todo subagente)

| # | Corte | Antes | Depois | Ganho |
|---|---|---|---|---|
| X1 | `INDEX.md`: as 15 linhas acima de 200 bytes viram 13 linhas curtas (tabela abaixo). As quatro linhas que apontam para `tech/28` viram duas | 9.322 | 1.713 | −7.609 |
| X2 | `INDEX.md`: uma frase no cabeçalho, "Procura por nome (função, tabela, variável): Grep em `docs/context/`." | 0 | 72 | +72 |
| X3 | `CLAUDE.md`, "Domínio": saem as três listas de rotas (públicas, de auth, autenticadas). Estão em `core.md`, "Arquitetura", menos `/convite/:id`, que é acrescentada lá antes do corte | 274 | 0 | −274 |
| X4 | `CLAUDE.md`, "Fluxo de trabalho": os cinco passos viram duas linhas (os comandos de verificação e as duas revisões), com ponteiro para `ai-engineering.md` | 605 | cerca de 200 | cerca de −400 |
| X5 | `CLAUDE.md`: a frase da feature em andamento vira "estado e fase atual: `docs/context/status.md`" | – | – | neutro |
| X6 | Skill `ctx-inbox`: descrição de 184 para até 130 bytes | 184 | 130 | −54 |
| X6b | Skill `ctx-cadastro` nova (o critério de skill pede: `tech/28` tem 68 KB) | 0 | cerca de 95 | cerca de +95 |
| | **Fixo depois dos cortes** (com os 139 bytes da linha desta spec) | 17.630 | cerca de 9.600 | **cerca de −8.030 (45%)** |

As 13 linhas novas do índice (bytes de cada uma, sem o fim de linha):

| Linha proposta | Bytes | Hoje |
|---|---|---|
| Retenção e limpeza de mensagens (bloco R) → `tech/30-caixa-de-entrada.md`, `docs/specs/pre-producao/spec.md` ("Bloco R") | 126 | 727 |
| MCP (só PRD e SPEC, sem código) → `docs/specs/mcp/spec.md` (índice) e a parte tocada | 91 | 309 |
| Assistente de chat e camada de modelo (só PRD e SPEC) → `docs/specs/assistant-chat/spec.md` (índice) e a parte tocada | 123 | 821 |
| Agentes, base de conhecimento e ajuste por exemplos (só PRD e SPEC) → `docs/specs/agentes/spec.md` (índice) e a parte tocada | 130 | 1.098 |
| Caixa de entrada: conversas, mensagens, fila, envio, tempo real, mídia → `tech/30-caixa-de-entrada.md`, `docs/specs/caixa-de-entrada/spec.md` | 146 | 1.464 |
| Login, sessão, verificação de e-mail, perfil e foto da conta → `tech/08-auth.md` (foto: `tech/27-lgpd-arquivos.md`) | 122 | 353 |
| LGPD: consentimento, exportação, exclusão, retenção, arquivos, logs, backup → `tech/27-lgpd-arquivos.md`, `lgpd.md` | 124 | 257 |
| Canais WhatsApp: módulos, webhooks, `channel_event`, limites por plano → `tech/29-canais-whatsapp.md`, `docs/specs/whatsapp-canais/spec.md` | 144 | 226 |
| Cadastro de clientes: telefone verificado e único, `claim`, etiquetas, campos, ficha da equipe → `tech/28-crm-cadastro.md`, `docs/specs/pre-producao/spec.md` (bloco T) | 172 | 1.251 + 499 + 380 |
| Importação de clientes (planilha, Google Planilhas) → `tech/28-crm-cadastro.md` ("Importação de clientes"), `docs/specs/pre-producao/spec.md` ("Bloco I") | 161 | 1.168 |
| Admin da plataforma: `/admin`, `/api/admin/*`, organizações, usuários, planos na tela → `tech/22-admin.md` | 113 | 260 |
| Planos, preços, trial, limites, features, `read_only`, `checkLimit` → `tech/23-billing-planos.md` | 102 | 239 |
| Cobrança manual, checkout, assinatura, faturas, webhooks de pagamento → `tech/24-billing-cobranca.md`, `src/lib/payments/providers/README.md` | 146 | 255 |

O que sai dessas linhas (rotas, funções, variáveis, nomes de fase) **não é apagado do
projeto**: a CT2 confere, termo a termo, que cada um aparece no arquivo de domínio apontado.
O que não aparecer é acrescentado lá, no "Mapa do arquivo" ou na seção do assunto, antes de a
linha encolher.

### Por caminho (cada vez que o arquivo é tocado, e de novo depois de compactar)

| # | Corte | Antes | Depois | Ganho |
|---|---|---|---|---|
| X7 | Corpo das cinco rules acima do teto desce a 4.000: `inbox` (−7.925), `banco-drizzle` (−3.340), `auth` (−3.128), `api-hono` (−2.477), `dashboard` (−549) | 37.419 | até 20.000 | pelo menos −17.419 |
| X8 | `paths:` com um dono. Exemplos conferidos: `src/lib/lgpd/**`, `src/lib/files/**`, `logger.ts` e `observability.ts` saem de `api-hono` (são de `lgpd-arquivos`); `src/components/phone/**`, `src/lib/legal/**` e `src/lib/profile/**` ficam em uma rule só | Maior carga: 19.702 | Até 9.000, junto com o X7 | pelo menos −10.702 na pior combinação |
| X9 | O glob sem arquivo sai; listas de arquivos soltos viram glob de pasta onde a pasta é do domínio (`auth` tem 32 entradas, `dashboard`, 30) | Frontmatter: 4.613 | Não estimado | Não estimado |

Abrir `src/api/inbox.ts` passa de 18.970 bytes de rules para, no máximo, 9.000.

### Sob demanda (cada vez que o arquivo é lido)

| # | Corte | Antes | Depois | Ganho |
|---|---|---|---|---|
| X10 | `status.md` guarda o estado; a narrativa vai para `status-historico.md` | 45.228 | até 15.000 | pelo menos −30.228 por leitura |
| X11 | `tech/30` e `tech/28` ganham "Mapa do arquivo"; o índice e as skills mandam ler o mapa e a seção | 80.939 e 68.726 por leitura inteira | O mapa mais uma seção | Não estimado: depende da seção |
| X12 | `core.md`, "Regras de Decisão": sai o que só repete o `CLAUDE.md`; fica o motivo | 1.224 (a seção; o arquivo tem 5.114) | Não estimado | Pequeno |

### No Cursor

| # | Corte | Antes | Depois | Ganho |
|---|---|---|---|---|
| X13 | `karpathy-guidelines.mdc` encolhe (PX5) | 2.638 | até 1.200 | pelo menos −1.438, sempre |
| X14 | As onze `.mdc` com par passam a ser geradas | 13 arquivos à mão | 2 à mão | Manutenção, não bytes |

## Formato do `INDEX.md`

- Duas colunas, como hoje: **Tarefa** e **Ler**.
- **Tarefa:** como a pessoa pediria, mais os termos que distinguem do vizinho. Nome de código só
  quando é assim que a tarefa é dita (`requireAuth`, `claim`, `read_only`).
- **Ler:** um arquivo, no máximo dois; um terceiro só se for a spec em andamento. Seção entre
  aspas quando a tarefa cabe em uma seção. Em arquivo acima de 30.000 bytes sem seção citada, a
  leitura começa pelo "Mapa do arquivo" (T10).
- Até 200 bytes por linha (T3). Sem caminho de código que não seja um `.md` (T9).
- Uma linha por tarefa, não uma por arquivo de código nem uma por fase. Quando duas linhas
  apontam para o mesmo arquivo e a mesma seção, viram uma.
- Feature só com PRD e SPEC: uma linha que aponta para o índice da spec. Quando o código
  existir, ela é trocada pelas linhas dos arquivos de domínio.

## Formato de rule

```markdown
---
description: <uma linha: o domínio, sem termo do domínio vizinho>
paths:
  - "src/lib/<domínio>/**"
  - "src/api/<domínio>.ts"
---

# <Domínio>: o que não quebrar

- <Restrição: sempre, nunca ou só por. Com o nome do ponto do código que a garante.>
- <...>

Detalhe e motivo: `docs/context/tech/NN-<domínio>.md`.
```

1. **Cada item é uma restrição que se confere ao editar.** Como o domínio funciona, lista de
   arquivos, exemplo e marca de fase ("C5", "T13", "R3a") vão para o arquivo de domínio.
2. **Não repete o `CLAUDE.md` nem outra rule.** Frase que duas rules de domínio precisam é de
   camada, e mora na rule de camada.
3. **Corpo de até 4.000 bytes** (T5). Item de até 400 (T14, aviso).
4. **`paths:` com um dono** (T6, T18). Prefira glob de pasta a lista de arquivos. Um arquivo de
   código casa com **uma** rule de domínio. Podem casar por cima só as rules de camada:
   `api-hono` (`src/api/**`), `rotas-ssr` (`src/routes/**`), `banco-drizzle` (`src/db/**`) e
   `ui-tema`.
5. **`description:` é obrigatória.** O Claude Code não a usa para carregar; é ela que vira a
   `description` do `.mdc` do Cursor.
6. **Termina com um ponteiro**, para um arquivo de domínio.
7. **Rule nova nasce junto do código** que ela cobre, nunca antes: glob sem arquivo reprova
   (T7).

Método para encolher uma rule que existe (CT4), para nenhuma restrição se perder:

- Cada frase da rule atual recebe um destino: **fica** (é restrição), **vai** para o arquivo de
  domínio (é explicação ou história; indicar a seção), ou **já está** lá (indicar onde).
- Nada é apagado sem destino. A tabela de destinos vai no corpo do commit.
- Uma rule por commit.

## Formato de skill `ctx-*`

Existe quando há leitura em ordem a indicar: mais de um arquivo, ou um arquivo acima de 30.000
bytes. Domínio de um arquivo pequeno não precisa de skill: a linha do índice basta. O critério
autoriza, não obriga: domínio com dois arquivos pequenos que a linha do índice já cita (cobrança,
LGPD) segue sem skill.

```markdown
---
name: ctx-<domínio>
description: Use ao planejar mudança em <domínio: três a seis termos que a pessoa diria>.
---

Leia nesta ordem, só o que a tarefa pede:

1. `docs/context/tech/NN-<domínio>.md`: o "Mapa do arquivo" e a seção da tarefa.
2. `docs/specs/<feature>/spec.md` (índice) e a parte tocada, se a feature está em andamento.
3. `<arquivo vizinho>`, se a tarefa cruza <fronteira>.

As regras do domínio carregam sozinhas ao abrir o código (`.claude/rules/<domínio>.md`).
Mudou o que esses arquivos descrevem: atualize-os no mesmo trabalho.
```

- Descrição de até 130 bytes (T4), sem termo do domínio vizinho.
- Corpo de até 1.500 bytes (T13, aviso). Sem o bloco "Lembre:": restrição é da rule.
- As sete que existem (`ctx-api-hono`, `ctx-auth`, `ctx-banco-drizzle`, `ctx-canais`,
  `ctx-dashboard`, `ctx-inbox`, `ctx-infra-deploy`) ficam por continuidade, mesmo as que não
  passariam no critério (o README as cita), e passam para este formato na CT2.
  `tech/28-crm-cadastro.md` tem 68 KB e não tem skill; pelo critério, ganha a `ctx-cadastro`.
- `prd`, `spec` e `context-budget` são comandos, não `ctx-*`; só o teto de descrição vale.

## Formato do arquivo de domínio

- **Cabeçalho**, como hoje: Escopo, Specs relacionadas, Paths do código.
- **"Mapa do arquivo"** logo abaixo, obrigatório acima de 30.000 bytes (T10): uma linha por
  seção, com o que ela responde. É o que o agente lê antes de escolher a seção.
- **Estado de fase não mora aqui.** "O que foi feito na fase X" é do `status-historico.md` ou da
  spec. O arquivo de domínio descreve o que vale hoje.
- Acima de 60.000 bytes, dividir por subtema é a recomendação (T16), e o índice ganha a linha
  do arquivo novo.

## `status.md` e `status-historico.md`

- `status.md`, até 15.000 bytes (T11): a tabela de fases; uma linha por programa ou spec, com
  estado, o que falta e o ponteiro; as pendências técnicas em aberto.
- `status-historico.md`: a narrativa do que cada fase entregou e os desvios de spec de fases
  concluídas. Sob demanda; o índice aponta para ele na mesma linha do `status.md`.
- Ao fechar uma fase, a linha dela volta a ser curta, e o detalhe desce para o histórico.

## Sincronia com o Cursor

### `scripts/rules-sync.mjs`

- Node puro (`node:fs`, `node:path`), sem dependência. Alvo: até 160 linhas.
- Lê cada `.claude/rules/<nome>.md` e escreve `.cursor/rules/<nome>.mdc`:

| Em `.claude/rules/` | Em `.cursor/rules/` |
|---|---|
| `description:` | `description:` (copiada) |
| `paths:` (lista YAML) | `globs:` em uma linha, separados por vírgula, com `{a,b}` expandido |
| – | `alwaysApply: false` |
| Corpo | Corpo idêntico, precedido de um comentário "gerado de `.claude/rules/<nome>.md`: edite lá e rode `npm run rules:sync`" |

- O leitor de frontmatter é próprio e estrito: chave desconhecida, falta de `description` ou de
  `paths` é erro.
- Sempre escreve LF.
- `npm run rules:sync` gera. `npm run rules:check` compara sem gravar, ignora CRLF × LF, lista
  o que falta, o que está desatualizado e o `.mdc` gerado que ficou sem fonte, e sai com 1.
- **Exceções escritas à mão**, em uma lista dentro do script: `ai-context-governance.mdc` e
  `karpathy-guidelines.mdc`. O script não as toca e não as apaga. Um teste falha se a lista
  citar arquivo que não existe.

### Comparação com o NexWei

| Ponto | NexWei (`scripts/sync-cursor-rules.mjs`, 155 linhas) | Bizu |
|---|---|---|
| Fonte | `.claude/rules/` | Igual |
| Dependências | Nenhuma | Igual |
| Conferência | Dentro do `npm test`, por um teste que roda `--check` | Um teste igual, e uma linha própria no CI, para a falha ter nome no log |
| Glob vivo | Teste "todo glob casa com um arquivo" | No medidor (T7), porque o glob morto também é assunto do orçamento |
| Exceções | Quatro `.mdc` à mão, uma delas por glob | Duas, ambas `alwaysApply` |
| Tamanho das rules | Convenção (~15 linhas), sem teste; 16 de 49 passam | Teto em bytes, com falha no CI |

O script do Bizu é **escrito do zero** a partir desta descrição. O do NexWei não é copiado: é
outro projeto do proprietário, de leitura apenas nesta sessão, e a descrição acima basta.

## O que muda nas specs dos itens 1 a 3

Vale desde a aprovação desta spec, em 2026-12-24. As três costuras já apontam para cá.

| Spec | Hoje diz | Passa a valer |
|---|---|---|
| Todas | Rule e skill "no orçamento de `ai-engineering.md`" | Tetos de `docs/context/orcamento.json`, conferidos por `npm run context:check` ao fim de cada fase |
| Todas | Rules "em par" em `.claude/rules/` e `.cursor/rules/` | Só `.claude/rules/<nome>.md`, com `description:` e `paths:`; o `.mdc` vem de `npm run rules:sync` |
| MCP | Uma rule `mcp.md` para `src/lib/mcp/**`, `src/lib/tools/**` e `src/components/assistants/**` | Duas (PX7): `mcp` (`src/lib/mcp/**`, `src/components/assistants/**`) e `ferramentas` (`src/lib/tools/**`). O núcleo de ferramentas é usado pelos três itens |
| MCP | `tech/31-mcp.md`: "se passar de ~300 linhas, dividir" em `31` e `32` | O corte é em bytes: "Mapa do arquivo" acima de 30.000; dividir acima de 60.000 |
| Chat | Uma rule `ai-chat.md` para `src/lib/ai/**`, `src/lib/ai-chat/**` e `src/components/ai-chat/**` | Duas (PX7): `ia-modelos` (`src/lib/ai/**`, `src/components/ai/**`) e `ai-chat` (`src/lib/ai-chat/**`, `src/components/ai-chat/**`), uma por arquivo de domínio (`tech/33` e `tech/34`) |
| Agentes | Rules para `src/lib/agents/**`, `src/lib/knowledge/**` e `src/lib/agent-tuning/**` | Sem mudança de desenho. Nomes: `agentes`, `conhecimento`, `ajuste-agentes` |
| MCP e chat | Regras novas no `CLAUDE.md` (três de cada) | Uma linha por regra, de até 150 bytes. O motivo vai para `core.md` |
| Todas | Skill `ctx-<x>` | No formato desta parte: roteiro de leitura, sem regras |
| Todas | Linha no `INDEX.md` | Até 200 bytes, sem lista de identificadores. Uma por arquivo de domínio quando o código existir; nos agentes, uma por fatia, como a spec deles já diz |
| Todas | `paths:` só com `src/lib/...` e componentes | A rule do domínio lista também os arquivos de rota do item em `src/api/`, com o nome que a spec do item der, como as rules `inbox` e `canais` já fazem |
| Agentes | O playground mostra o peso "pela régua do núcleo (3,5 bytes por token)" | Sem mudança. A constante é a mesma do `orcamento.json`, travada por teste (`spec-orcamento.md`) |
| Todas | Rule criada na fase de documentação | Rule criada na fase em que o código coberto nasce, porque glob sem arquivo reprova (T7) |

Assim, as rotas de API de cada item casam com a rule de camada
`api-hono` e com a rule do domínio. O teto de carga (T6) vale para o par: 8.000 bytes de corpo e
1.000 para os dois frontmatters.
