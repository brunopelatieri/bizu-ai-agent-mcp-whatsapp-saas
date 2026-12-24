# SPEC: Otimização de contexto do Bizu (índice)

- **Status:** aprovada em 2026-12-24 pelo proprietário, com as decisões PX1 a PX8 do PRD e
  nenhuma pergunta dele em aberto. A aprovação vale para este desenho; nenhuma fase foi
  executada, e o que as fases CT1 a CT6 mostrarem diferente do previsto volta ao proprietário
- **PRD:** `docs/specs/otimizacao-contexto/prd.md`
- **Data:** 2026-12-24
- **Programa:** item 4 de 4. Escrita antes da implementação dos itens 1 a 3 (decisão do
  proprietário de 2026-12-24), para que as rules, skills e arquivos de contexto deles nasçam no
  formato novo.
- **Contexto carregado:** `core.md`, `ai-engineering.md`, `atualizar-template.md`,
  `docs/specs/README.md`, os modelos de `docs/specs/_templates/`, as onze rules, as dez skills e
  as costuras das specs do MCP, do chat e dos agentes.

**Nenhum código foi escrito e nenhum arquivo de contexto foi reorganizado.** Esta SPEC descreve
a mudança; quem a faz são as fases de `spec-plano.md`. O que esta sessão alterou fora desta
pasta: uma linha no `INDEX.md`, o estado no `status.md` e o trecho de costura das três specs
vizinhas, marcado "(contexto)".

## Como ler

Abra este índice e só a parte que a tarefa toca.

| Arquivo | Conteúdo | Fases |
|---|---|---|
| `spec.md` | Onde entra, linha de base em resumo, decisões, o que vem do ECC, impacto no MCP e nas specs vizinhas, projetos derivados, o que foi conferido | todas |
| `spec-orcamento.md` | Régua, linha de base completa, tetos com motivo, o que acontece quando estoura, o medidor, a medição contínua | CT1, CT-M1 a CT-M3, CT-F |
| `spec-formatos.md` | Onde cada informação mora, cortes com o ganho, formato do índice, da rule, da skill e do arquivo de domínio, sincronia com o Cursor, o que as specs dos itens 1 a 3 ajustam | CT2 a CT6 |
| `spec-plano.md` | Fases, o que prova cada uma, ordem em relação aos itens 1 a 3, prova de roteamento, modelo recomendado | todas |
| `spec-referencias.md` | O que foi lido no ECC, no NexWei e na documentação do Claude Code, com licença, versão e quem leu | CT0 |

## Onde entra

- **Scripts:** `scripts/context-budget.mjs` e `scripts/rules-sync.mjs` (novos), com os tipos em
  `.d.mts` e os testes em `src/lib/contexto/`, como o `sync-emojibase` já faz.
- **`package.json`:** `context:budget`, `context:check`, `rules:sync`, `rules:check`.
- **CI:** duas linhas no job `check` de `.github/workflows/ci.yml`. Não precisam de banco.
- **Contexto:** `CLAUDE.md`, `docs/context/` (`INDEX.md`, `core.md`, `ai-engineering.md`,
  `status.md`, `receitas.md`, `atualizar-template.md`, os arquivos grandes de `tech/`),
  `.claude/rules/`, `.claude/skills/`, `.cursor/rules/` e `docs/specs/_templates/spec.md`.
- **Arquivos novos de contexto:** `docs/context/orcamento.json` (tetos),
  `docs/context/contexto-medicoes.md` (registro) e `docs/context/status-historico.md`.
- **Não muda:** código de produto em `src/`, banco, rotas, telas, dependências, variáveis de
  ambiente. Nenhum hook e nenhum `.claude/settings.json`.

## Linha de base (resumo)

Medida em 2026-12-24, commit `9fd57c4`, bytes UTF-8 com LF. Tabelas completas em
`spec-orcamento.md`.

| O que | Bytes | Tokens (÷ 3,5) |
|---|---|---|
| Fixo: `CLAUDE.md` (5.093) + `INDEX.md` (11.620) + nome e descrição das dez skills (917) | 17.630 | 5.037 |
| Rules sem `paths:` | 0 | 0 |
| Rules por caminho: onze, somadas | 52.912 | 15.118 |
| Maior rule: `inbox.md` | 12.290 | 3.511 |
| Maior carga ao abrir um arquivo: `banco-drizzle` + `inbox` (`src/db/schema/inbox.ts`) | 19.702 | 5.629 |
| Sob demanda: `docs/context/**`, 41 arquivos | 563.896 | 161.113 |
| Maior arquivo sob demanda: `tech/30-caixa-de-entrada.md` | 80.939 | 23.125 |
| Só no Cursor, sempre: duas rules `alwaysApply` | 4.400 | 1.257 |

A meta escrita em `ai-engineering.md` (~3 mil tokens, bytes ÷ 4) equivale a 12.000 bytes. O
fixo está em 17.630.

## Decisões

Todas são de quem escreveu esta SPEC (Claude) e foram aprovadas pelo proprietário em
2026-12-24, junto com a SPEC. As decisões que partiram dele são a ordem (este item antes do código dos outros três) e as respostas PX1 a PX8
do PRD, que confirmam os tetos (OC2, OC3, OC5, OC12), a régua única (OC1), a falta de hook (OC13), a
rule por dono nos itens 1 a 3 e o aceite da prova de roteamento.

| # | Decisão | Motivo | Alternativa descartada |
|---|---|---|---|
| OC1 | A unidade é o byte UTF-8 com fim de linha LF. Token é só exibição: bytes ÷ 3,5 | Byte é determinístico e igual no Windows e no CI. 3,5 é a régua que as três specs já usam | Linha (esconde a linha longa: a rule `inbox` tem 27 linhas e 11.925 bytes); caracteres ÷ 4 (duas réguas no projeto); tokenizador real (dependência nova, muda por modelo) |
| OC2 | O fixo tem um teto duro, 12.000 bytes, e uma partilha indicativa entre `CLAUDE.md`, índice e skills | É a meta que já existia, na mesma conta (3 mil × 4). Um número só deixa um arquivo usar a folga do outro | Teto duro por arquivo (trava um com folga no outro); os 8.000 tokens do perfil enxuto do ECC (é de catálogo de plugin, sem base aqui) |
| OC3 | O `INDEX.md` continua importado pelo `CLAUDE.md`, com uma linha de até 200 bytes por tarefa e sem lista de identificadores de código (nome de código só quando é assim que a tarefa é dita) | O índice é o roteador: custa pouco se for curto, e uma exploração errada custa mais que ele inteiro. 23 das 38 linhas já cabem em 200 bytes | Tirar o import e mandar ler (o agente pula a leitura); manter as listas de identificadores (dez linhas são 72% do peso) |
| OC4 | Nome de função, tabela ou variável se acha com Grep em `docs/context/`. Arquivo grande tem "Mapa do arquivo" no topo | O nome já está no arquivo de domínio; repeti-lo no índice é pagar por ele em toda sessão | Um segundo índice só de identificadores (mais um arquivo para manter em dia) |
| OC5 | Rule é a lista do que não quebrar no domínio: sempre com `paths:` e `description:`, corpo de até 4.000 bytes. Como funciona e a história das fases ficam no arquivo de domínio | A rule carrega inteira; não dá para lê-la por seção. 4.000 bytes é o que "40 linhas" queria dizer, a 100 bytes por linha | Manter o limite em linhas; rule sem teto |
| OC6 | Um arquivo de código tem uma rule de domínio dona e, no máximo, rules de camada por cima. A soma carregada por arquivo tem teto de 9.000 bytes, e casar com duas rules de domínio reprova (T6, T18) | É o maior custo por tarefa hoje (19.702 bytes) e nenhum limite atual o enxerga | Medir só o tamanho de cada rule |
| OC7 | Skill `ctx-*` nova só nasce quando há leitura em ordem a indicar (mais de um arquivo, ou arquivo acima de 30.000 bytes); o critério autoriza, não obriga. O corpo é o roteiro de leitura. Descrição de até 130 bytes. As sete que existem ficam por continuidade, sem o bloco "Lembre:" | Regra na skill repete a rule; uma fonte por fato. 130 bytes é o dobro da mediana de hoje (63) e só uma descrição passa | Uma skill por rule (repete a linha do índice); skill com `paths:` (duplicaria a rule); `disable-model-invocation` em `prd`, `spec` e `context-budget` (ganha uns 200 bytes e o agente deixa de poder chamá-las) |
| OC8 | `.claude/rules/` é a fonte. `.cursor/rules/*.mdc` é gerado por `npm run rules:sync` e conferido por `rules:check` no CI. As exceções escritas à mão ficam em uma lista no script | Manutenção "em par" já divergiu. É o desenho que o NexWei usa e que lá se mantém em dia | Continuar à mão; uma terceira pasta neutra como fonte (um formato a mais); copiar o `cursor-rule.js` do ECC (usa `js-yaml`, converte só na instalação e não confere) |
| OC9 | Os tetos ficam em `docs/context/orcamento.json`, cada um com `motivo` e `modo`. Os documentos apontam para ele e não repetem número | Um lugar para o derivado ajustar; o script não precisa ler tabela em markdown | Números no `ai-engineering.md` (dois lugares, que divergem) |
| OC10 | O medidor é um script Node puro, com `context:budget` (relatório) e `context:check` (reprova), este no CI. A skill `context-budget` passa a rodar o script | Medir fora do modelo não gasta contexto e dá o mesmo número sempre | A skill que manda o modelo somar; hook; só o `/context` (não roda no CI e a documentação não cita saída de máquina) |
| OC11 | Arquivo de `docs/context/` acima de 30.000 bytes precisa da seção "Mapa do arquivo". Dividir é recomendação acima de 60.000 | O mapa custa pouco e permite ler só a seção. 30.000 bytes são mais que o dobro do fixo inteiro | Teto duro de tamanho (travaria uma fase de feature por causa de documentação) |
| OC12 | `status.md` guarda o estado atual, até 15.000 bytes. A narrativa de fase concluída vai para `status-historico.md` | É o arquivo sob demanda mais lido, e hoje são 45 KB. No NexWei, sem teto, o `status.md` voltou a 41 KB três dias depois de cortado | Manter um arquivo só |
| OC13 | Nenhum hook, nenhum `.claude/settings.json` versionado, nenhum agente de projeto, nenhuma memória de sessão própria | Ver "O que vem do ECC" | Os hooks de sessão e de compactação do ECC |
| OC14 | Nada do ECC é copiado. Entram ideias, listadas abaixo | Cada peça copiável ou depende de `scripts/lib` do ECC, ou é menor que o que o Bizu precisa. O `ai-engineering.md` já diz que o projeto não depende dele | Copiar com o aviso da licença MIT |
| OC15 | Compactação e escolha de modelo continuam orientação escrita em `ai-engineering.md`, com dois acréscimos: gravar o estado no arquivo do plano antes de compactar, e lembrar que cada subagente paga o bloco fixo | A documentação diz que rules com `paths:` saem do contexto na compactação e voltam sob demanda, e que o subagente carrega `CLAUDE.md` e rules | Hook que sugere compactar |
| OC16 | Cada medição vira uma linha em `docs/context/contexto-medicoes.md`. Teto só muda junto com uma linha nova ali | Deixa rastro de por que um número subiu | Registrar no `status.md` (engorda o arquivo que se quer encolher) |
| OC17 | A régua do medidor e a do produto são a mesma. Os tetos do produto continuam nas specs dos itens 1 a 3. Um teste compara as duas constantes quando `src/lib/tools/` existir | A spec dos agentes já promete o peso do agente "pela régua do núcleo" | Um medidor só para tudo (misturaria ferramenta de desenvolvimento com código de produto) |
| OC18 | Cada teto nasce em modo `aviso` e vira `falha` na fase que o cumpre | O CI não pode reprovar o `main` no dia em que o medidor entra | Ligar tudo de uma vez |
| OC19 | Os testes dos scripts seguem o precedente do `sync-emojibase`: teste em `src/lib/contexto/`, tipos em `scripts/*.d.mts` | O Vitest só inclui `src/**/*.test.ts`; não muda a configuração | Incluir `scripts/` no Vitest |

## O que vem do ECC

Lido no commit `88e768f5` do ECC (versão 2.2.3), por subagente, só leitura. Licença: MIT,
"Copyright (c) 2026 Affaan Mustafa" (arquivo `LICENSE`). **Nada é copiado**, então não há aviso
de licença a manter. Se um dia algo for copiado, o aviso MIT acompanha o arquivo.

| Tema | No ECC | No Bizu | Motivo |
|---|---|---|---|
| Orçamento de contexto | Skill `context-budget`: hoje manda usar o `/context`; separa o custo sempre carregado do corpo sob demanda. A versão antiga tinha limites em linhas e palavras | **Ideia:** a separação fixo × sob demanda e a medição fora do modelo. Script e tetos próprios | Os limites de lá são para catálogo de plugin, e em linhas |
| Compactação | Skill `strategic-compact` e hook `suggest-compact.js` (387 linhas, mais bibliotecas), que sugere compactar pelo tamanho do transcript | **Ideia:** a tabela "quando compactar", que o `ai-engineering.md` já tem no item 8, e "grave o plano em arquivo antes". **Fora:** o hook | Depende de `scripts/lib`; o aviso é conforto, não correção |
| Hooks de sessão e memória | `session-start` injeta até 8.000 caracteres por sessão; `session-end` grava no home a cada resposta; `pre-compact` chama um modelo para resumir | **Fora** | Somaria ao fixo o que esta spec corta. Grava fora do repositório. O estado do Bizu já mora em `status.md` e no `spec-plano.md` da feature, versionados. O Claude Code já tem memória automática por máquina |
| Perfis de hook | `ECC_HOOK_PROFILE`, `run-with-flags.js` | **Fora** | Sem hook, não há o que ligar |
| Rules | `common/` sem `paths:` (cerca de 20 KB sempre carregados) e pastas por linguagem com `paths:` | **Já adotado:** `paths:` por domínio. **Fora:** rule sempre carregada | O teto de rule sem `paths:` é zero |
| Skills | 329 skills, de 200 a 500 linhas. `docs/capability-surface-selection.md`: rule é restrição por caminho, skill é fluxo sob demanda | **Ideia:** essa fronteira (OC5, OC7). **Fora:** o catálogo | Skill de projeto aqui é um roteiro de poucas linhas |
| Local das skills | `docs/SKILL-PLACEMENT-POLICY.md`: curadas no repositório, aprendidas no home | **Ideia:** o orçamento só conta o que é versionado em `.claude/skills/`. Skill pessoal fica no home | O template não controla a máquina de quem clona |
| Agentes | 72 agentes de plugin | **Fora:** nenhum em `.claude/agents/` | Cada agente soma descrição ao fixo; os embutidos do Claude Code cobrem busca e plano |
| Comandos | 99, entre eles `/learn`, `/checkpoint`, `/save-session` | **Fora.** Ficam `/prd`, `/spec` e `/context-budget` | Dependem do home e de `scripts/lib` |
| Escolha de modelo | `rules/common/performance.md` e `commands/model-route.md` | **Já adotado:** a tabela do `ai-engineering.md` e a coluna de modelo dos planos | Nada a acrescentar |
| Ajustes de ambiente | `docs/token-optimization.md`: modelo de subagente leve, modelo padrão equilibrado, limpar a conversa entre tarefas | **Ideia, como texto:** citar no `ai-engineering.md` como ajuste pessoal, não versionado | É preferência de quem desenvolve. Os nomes das variáveis não foram conferidos na documentação do Claude Code |
| Conectores MCP | Menos de 10 servidores e de 80 ferramentas ativas | **Já adotado** no item 10 do `ai-engineering.md`, sem número | O projeto não versiona `.mcp.json`; conector é da máquina |
| Cursor | Converte `paths:` em `globs:` na instalação (`cursor-rule.js`). As rules do Cursor versionadas lá divergem da fonte | **Ideia:** a conversão. Com conferência no CI, que lá não existe | OC8 |
| Perfis de instalação e manifestos | `manifests/install-profiles.json` | **Fora** | O Bizu não é plugin |

## Impacto no MCP

**Nenhum.** Esta feature não cria dado nem ação de produto: é ferramenta de desenvolvimento e
documentação, sem rota, tabela ou tela. Não há o que expor como ferramenta. O ponto de contato é
outro: a régua de 3,5 bytes por token é a mesma do peso do `tools/list`
(`docs/specs/mcp/spec-ferramentas.md`, "Peso da lista de ferramentas"), e a medição do fim do
item 1 anota esse peso no registro, sem mexer nos tetos de lá.

## Impacto nas specs dos itens 1 a 3

O detalhe está em `spec-formatos.md`, "O que muda nas specs dos itens 1 a 3". Em resumo:

1. A rule de cada item é escrita só em `.claude/rules/`, com `description:` e `paths:`. O
   `.mdc` do Cursor é gerado; "em par" deixa de valer.
2. O orçamento de referência deixa de ser o texto do `ai-engineering.md` e passa a ser
   `docs/context/orcamento.json`, conferido por `npm run context:check` em cada fase.
3. Rule por dono (PX7): sete rules no lugar de cinco.
4. Skill `ctx-*` com roteiro de leitura e sem regras.
5. Linha do `INDEX.md` de até 200 bytes; regra nova do `CLAUDE.md` em uma linha.
6. Arquivo de domínio novo com cabeçalho e, acima de 30.000 bytes, "Mapa do arquivo". O limite
   "~300 linhas" da spec do MCP passa a ser esse.

**Editado nesta sessão**, só nas costuras e marcado "(contexto)": `docs/specs/mcp/spec.md`
("Portas" e "Atualização de contexto"), `docs/specs/assistant-chat/spec.md` ("Costuras para o
item 3" e "Atualização de contexto") e `docs/specs/agentes/spec.md` ("Costura para o item 4" e
"Atualização de contexto"). Nenhuma decisão delas mudou. Com esta SPEC aprovada em
2026-12-24, os acréscimos passaram a valer nas três.

## Projetos derivados

- **O que herdam:** os dois scripts, o `orcamento.json`, os formatos e a prova de roteamento.
- **O que ajustam:** os números do `orcamento.json`, cada um com o próprio `motivo`. O derivado
  com mais domínios pode precisar de um fixo maior; o que o método pede é que a mudança apareça
  no arquivo e no registro de medições.
- **Ao adaptar** ("Adaptar para um novo projeto", em `ai-engineering.md`): depois de reescrever
  o `CLAUDE.md` e criar as rules do domínio, rodar `npm run rules:sync` e
  `npm run context:check`.
- **Ao remover o código de um domínio:** a entrada de `paths:` que o cobria fica sem arquivo, e
  o check aponta. Apaga-se a entrada ou, se a rule ficou vazia, a rule, a skill e a linha do
  índice.
- **Ao atualizar pelo template** (`atualizar-template.md`): três linhas novas em "Conflitos
  esperados". `orcamento.json`: fique com os seus números e leia os motivos novos.
  `.cursor/rules/*.mdc`: não resolva à mão; aceite qualquer lado e rode `npm run rules:sync`.
  `contexto-medicoes.md`: o registro é do seu projeto, como o `CHANGELOG.md`.
- **Para tirar tudo:** apagar `scripts/context-budget.*`, `scripts/rules-sync.*`,
  `src/lib/contexto/`, `docs/context/orcamento.json`, `docs/context/contexto-medicoes.md`, a
  skill `context-budget`, os quatro scripts do `package.json`, as duas linhas do CI e o
  ponteiro para o orçamento em `ai-engineering.md`. Nada em `src/` de produto importa esses
  arquivos. Sem o gerador, as rules do Cursor voltam a ser mantidas à mão.

## Perguntas em aberto

- **Do proprietário:** nenhuma. QX1 a QX8 foram fechadas em 2026-12-24 (PX1 a PX8, no PRD). A
  PX6 adia uma delas: `AGENTS.md` como fonte única volta na CT-F.
- **Que dependem de execução:** se o Claude Code aceita `description:` no frontmatter de uma
  rule sem efeito colateral (CT3 confere; o NexWei usa em 49 rules); o quanto a régua de 3,5 se
  afasta do `/context` real (CT1 confere uma vez; cada medição repete).
- **Que só existem com código:** o peso real das rules e skills dos itens 1 a 3 e o peso de
  contexto dos agentes no playground (CT-M1 a CT-M3).

## O que foi e o que não foi conferido

**Medido neste repositório em 2026-12-24** (commit `9fd57c4`, por script temporário fora do
repositório, bytes com LF): os tamanhos de `CLAUDE.md`, `INDEX.md`, das onze rules e das dez
skills; as 38 linhas do índice, uma a uma; a carga de rules para cada um dos 1.203 arquivos
versionados; o glob sem arquivo; os 41 arquivos de `docs/context/`; as duas rules
`alwaysApply` do Cursor. O checkout é Windows com `core.autocrlf=true`; com CRLF cada arquivo
tem um byte a mais por linha, e os números daqui já descontam isso.

**Lido neste repositório:** `ai-engineering.md`, `core.md`, `atualizar-template.md`,
`docs/specs/README.md`, os dois modelos, a skill `context-budget`, o frontmatter das onze
rules, o corpo das rules `rotas-ssr` e `canais` e o começo do da `inbox`, o corpo das sete skills `ctx-*`, o `ci.yml`, o
`vitest.config.ts` e as costuras das três specs. O corpo das outras oito rules foi medido, não
lido linha a linha.

**Lido por subagentes, não relido por quem escreveu:** o ECC, o NexWei e a documentação do
Claude Code (`spec-referencias.md`).

**Estimado, não medido:** o ganho de cada corte (`spec-formatos.md`); as linhas novas do índice
foram escritas e medidas, mas não aplicadas. A projeção do fixo depois dos itens 1 a 3.

**Não conferido:** o tokenizador real (a régua é estimativa); se o frontmatter de uma rule
entra no contexto ou só o corpo (a conta inclui o arquivo inteiro, por cautela); se o Cursor lê
`AGENTS.md` ou `CLAUDE.md`; a origem e a licença do texto de `karpathy-guidelines.mdc`; os nomes
das variáveis de ambiente que o ECC recomenda; se o índice cortado roteia tão bem quanto o
atual (é o que a prova de roteamento mede na CT2).

**Releitura de consistência:** feita em 2026-12-24 por um leitor independente (subagente, em
Sonnet), sobre os seis arquivos e oito fatos do repositório. Apontou 16 pontos (3 altos, 8
médios e 5 baixos), todos tratados no texto. Os três altos: o medidor listava arquivo apagado
sem `git rm`; o `status-historico.md` nasceria acima de 30.000 bytes sem mapa; e `CLAUDE.md`,
`core.md` e a rule de governança do Cursor continuariam mandando editar as rules "em par". A
aritmética das tabelas fechou.

**Segunda releitura:** feita em 2026-12-24, depois dessas correções, por outro leitor
independente (subagente, em Sonnet), que mediu de novo os fatos da linha de base. Apontou 14
pontos (1 alto, 3 médios e 10 baixos), todos tratados. O alto era erro do script temporário
desta sessão: ele casava `pasta/**` só com o primeiro nível, e a carga de rules por arquivo
saiu subestimada. Medida de novo, com o casamento conferido contra o `path.matchesGlob` do
Node: a maior carga é 19.702 bytes e não 18.970; há 141 arquivos acima de 9.000 e não 128; 594
arquivos de `src/` casam com alguma rule e não 500; e só um glob está sem arquivo, não dois. O
medidor ganhou um caso de teste para isso. Os outros: o índice permite nome de código quando é
assim que a tarefa é dita (RF-04 e OC3 diziam "sem identificadores"); o modelo de PR também diz
"em par" e entra na CT3; o X12 citava o tamanho do `core.md` inteiro como o da seção; e
arredondamentos de uma unidade. Depois destas correções não houve terceira releitura.

## Atualização de contexto

Feito nesta sessão (só documentação): a linha da feature em `docs/context/INDEX.md` e o estado
em `docs/context/status.md` ("Programas em planejamento").

A fazer nas fases, cada item na fase indicada em `spec-plano.md`:

- [ ] `docs/context/orcamento.json` e `docs/context/contexto-medicoes.md` (novos)
- [ ] `docs/context/ai-engineering.md`: "Orçamento de contexto" aponta para o `orcamento.json`;
      régua de 3,5; os dois acréscimos da OC15; os passos de "Adaptar para um novo projeto"
- [ ] `docs/context/core.md`: tabela "Níveis de contexto" sem número repetido; "Regras de
      Decisão" sem o que já está no `CLAUDE.md`; o passo 5 troca "~300 linhas" pelo mapa
- [ ] `docs/context/INDEX.md` e `CLAUDE.md`: os cortes de `spec-formatos.md`; no `CLAUDE.md`,
      em `core.md` e em `ai-context-governance.mdc`, o fim de "em par"
- [ ] `docs/context/status.md` e `status-historico.md` (novo)
- [ ] `docs/context/tech/28-crm-cadastro.md` e `30-caixa-de-entrada.md`: "Mapa do arquivo",
      que o `status-historico.md` também ganha
- [ ] `docs/context/receitas.md`: "domínio novo: arquivo, rule, skill e linha do índice"
- [ ] `docs/context/atualizar-template.md`: as três linhas de conflito e os dois comandos
- [ ] `docs/context/tech/15-qualidade.md` e `tech/04-scripts.md`: os comandos novos e o CI
- [ ] `.claude/rules/` (formato e `description:`), `.cursor/rules/` (gerado), `.claude/skills/`
- [ ] `docs/specs/_templates/spec.md`: a lista "Atualização de contexto"
- [ ] `README.md` e `CONTRIBUTING.md`: os comandos e o fim de "sempre em par"
- [ ] `.github/pull_request_template.md`: o item das rules sem "em par"
- [ ] `CHANGELOG.md`: os scripts novos
