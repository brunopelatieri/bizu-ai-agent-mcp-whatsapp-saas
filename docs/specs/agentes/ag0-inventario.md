# AG0: inventário e prova

- **Parte de:** `spec-plano.md` ("O que a AG0 precisa provar").
- **Feito em:** 2026-12-24. **Nenhum código de produto.**
- **Protótipo:** branch local `proto/ag0` (commit `5f4d318`), que não é mesclado nem enviado. Os
  arquivos `laco.txt`, `fila.txt` etc. citados abaixo estão em `proto/ag0/` nele. Caminhos `ai/…` e
  `pg-boss/…` são de `node_modules`, nas versões da próxima seção.
- **`generateModel` e `streamModel` ainda não existem** (são da AC1). A prova usou `generateText` e
  `streamText`, que os dois vão chamar, com um executor em miniatura.
- **Turnos reais** em Anthropic, OpenAI, Google e OpenRouter, com as chaves do proprietário e só
  texto de mentira. Gasto estimado: cerca de US$ 0,12. **A xAI direta recusou a chave salva.**

## Resumo

- **O desenho se sustenta.** Sub-agente como ferramenta, parada e orçamento da árvore, espera por
  decisão, fila e ouvinte da ingestão funcionam. Nenhum plano B estrutural foi preciso.
- **Três pontos não valem como escritos:** a "trava da árvore" para rodar delegações em série trava
  a execução com dois níveis (2); a política de fila que o projeto usa hoje perderia mensagem do
  contato (7); e o porte do divisor de texto do Mastra embute código do LangChain (12).
- **Um corte silencioso confirmado:** o OpenRouter corta o meio do texto, sem aviso, em modelo de
  janela pequena (13). Há como desligar.
- **Dois achados fora da lista:** o uso de um passo se perde se for contado no fim do passo, e
  sub-agente que esgota os passos devolve texto vazio.

As mudanças de desenho estão em "Propostas" e foram aceitas pelo proprietário em 2026-12-24.

## Versões exatas

Todas iguais às da AC0; nenhuma outra foi precisa. Node 24.22.2.

| Pacote | Versão | | Pacote | Versão |
|---|---|---|---|---|
| `ai` | 7.1.20 | | `@ai-sdk/xai` | 5.0.70 |
| `@ai-sdk/react` | 4.0.216 | | `@openrouter/ai-sdk-provider` | 3.1.0 |
| `@ai-sdk/anthropic` | 4.0.128 | | `pg-boss` (já no projeto) | 12.38.1 |
| `@ai-sdk/openai` | 4.0.144 | | `zod` (já no projeto) | 4.6.7 |
| `@ai-sdk/google` | 4.0.149 | | | |

## Veredictos

| # | Assunto | Veredicto | Evidência |
|---|---|---|---|
| 1 | Sub-agente dentro do `execute` | **Provado** | O `execute` recebe o `abortSignal`. O uso do pai não inclui o do filho (pai 2.210, filho 550). Parada com três níveis: 113 ms, com o aborto aos 100 ms, a chamada do neto cortada no provedor e nenhuma chamada nova. Com chave real, 3 a 10 ms depois do aborto em quatro provedores. `laco.txt` (1, 1b), `real-*.txt` |
| 2 | Delegações em série | **Dá para rodar em série, mas não pela "trava da árvore", e a spec muda assim:** `toolCallConcurrency: 1` em cada chamada ao modelo (P1) | Sem nada, o SDK roda em paralelo. Trava única: com dois níveis o neto espera a vez que o pai segura, e a execução para (impasse reproduzido). Com `toolCallConcurrency: 1` não trava e a ordem se mantém. `laco.txt` (2, 2b); `ai/src/generate-text/generate-text.ts:180`, `execute-tools.ts:108`. Real: os quatro provedores pediram as duas delegações no mesmo passo, e elas rodaram em série |
| 3 | A releitura aborta o laço | **Provado, pelo `abortSignal`, não por exceção nos ganchos** (P2) | Exceção em `onStepStart`, `onStepEnd` e `onToolExecutionStart` é engolida: 3 chamadas e fim normal. Em `prepareStep`, abortar **e** lançar para sem chamada nova; só abortar ainda faz uma chamada a mais, já cancelada. Abortar em `onStepEnd` também para. `laco.txt` (3, 3b, 3c) |
| 4 | `state` em jsonb | **Provado** em Anthropic, OpenAI, Google e OpenRouter. xAI direta: **não deu para provar** (chave recusada). O plano B "raciocínio desligado" **não vale**: a AC0 já o trocou | Mensagens voltam iguais nos oito modelos testados (muda só a ordem das chaves), com raciocínio ligado. Detalhe em "Estado e continuação" |
| 5 | Pendente para o laço | **Provado** com `generateText`, nos mesmos quatro. xAI direta: **não deu para provar** | Para em `waiting_decision` sem chamada nova: `laco.txt` (5) e `real-*.txt` (estado) |
| 6 | Peso com 8 sub-agentes e três conjuntos | **Provado: cabe** em quatro provedores. xAI direta: **não deu para provar**; a janela publicada é de 500 mil tokens ou mais. A **régua de 3,5 bytes por token subestima na Anthropic** (P7) | 48 ferramentas aceitas em todos. Fixo por passo: 26.965 tokens (Anthropic), 16.387 (Google), 13.516 (OpenAI e OpenRouter). Detalhe em "Peso e custo" |
| 7 | pg-boss: atraso, `retryLimit: 0`, cron | **Provado, com política `stately`** (P5). A `exclusive`, usada hoje no projeto, **não serve** | `stately` agrupa, cria job novo para a mensagem que chega durante a execução e nunca roda dois juntos. `exclusive` descarta essa mensagem. `retryLimit: 0` roda uma vez, também depois de expirar. Cron com dois processos: um disparo por minuto em três minutos. `fila.txt`, `cron2.txt`; `pg-boss/dist/plans.js:1239-1281` |
| 8 | `AfterCommit` | **Provado** | Teste com o banco e a ingestão reais: o ouvinte, por outra conexão, já vê a mensagem; ouvinte que lança deixa o aviso `processed` e o efeito seguinte roda; transação que falha não chama o ouvinte. `tests/db/ag0-aftercommit.test.ts` (no `proto/ag0`), 3 de 3; `src/lib/channels/events.ts:357-396`. Resta uma janela pequena (P9) |
| 9 | `sender_type` por valor | **Provado** (lista levantada) | Seção "Onde `sender_type` é tratado por valor" (P10) |
| 10 | Ler o stream sem o módulo do chat | **Provado** | `DefaultChatTransport`, `readUIMessageStream` e `useChat` vêm de `ai` e `@ai-sdk/react`, dependências do app. Leram uma rota de playground, com ferramenta, texto e metadados, num checkout sem `src/lib/ai-chat` nem `src/components/ai-chat`. `tela.txt`. Vale enquanto os componentes comuns ficarem em `src/components/ai/`, como a spec já prevê |
| 11 | Custo de uma execução típica | **Provado:** US$ 0,002 a 0,008 nos modelos padrão. `AGENT_RUN_BUDGET_USD = 1.00` fica. xAI direta: **não deu para provar** | Seção "Peso e custo" |
| 12 | Licença do divisor de texto | **Não vale portar com atribuição só ao Mastra, e a spec muda assim:** escrever do zero, a saída já prevista (P8) | `mastra/packages/rag/src/document/transformers/character.ts` repete a estrutura e os comentários do `langchain_text_splitters/character.py` (MIT), sem crédito. Portar pediria os dois avisos |
| 13 | Corte silencioso | **Há, no OpenRouter, com modelo de janela pequena, e a spec muda assim:** desligar o corte e recusar antes de enviar (P6). Dentro da janela, nenhum corte em quatro provedores. **Acima da janela, nos provedores diretos, não deu para provar:** o teste custaria uma entrada de 1 milhão de tokens. O risco é baixo: Anthropic e OpenAI documentam erro 400; Google e xAI não dizem | Seção "Bloco grande" |

## Detalhes que a implementação precisa

### Uso e parada

- `generateText` abortado rejeita com o motivo do sinal, e o erro **não traz** uso nem passos.
- O uso de uma chamada ao modelo sai em `onLanguageModelCallEnd`, **antes** das ferramentas do
  passo. Se a parada chega durante uma ferramenta (o caso comum: uma delegação longa), em
  `streamText` o `onStepEnd` não dispara e `onAbort` traz `steps` vazio. Contar no fim do passo
  perderia uma chamada já paga. `laco.txt` ("U").
- Contando ali, o filho já começa sabendo o que o pai gastou.
- Só a chamada cortada no meio fica sem uso. Ela é estimada, como a AC0 decidiu.
- Orçamento comum: o filho estoura, a árvore inteira termina com `AGENT_BUDGET_REACHED` e o pai não
  chama o modelo de novo. O teto pode ser passado pela última chamada, limite que a spec já registra.

### Estado e continuação

| Modelo, com esforço médio | Do jsonb, com o bloco | Do jsonb, **sem** o bloco |
|---|---|---|
| `claude-haiku-5-5`, `claude-sonnet-5-6` | Aceito | Aceito |
| `gpt-6-luna`, `gpt-6.2-sol` | Aceito | Aceito |
| OpenRouter: `openai/gpt-6-luna`, `anthropic/claude-sonnet-5.6` | Aceito | Aceito |
| Google: `gemini-3.5-flash-lite` | Aceito, resposta vazia | Aceito, resposta vazia |
| Google: `gemini-helium` | Aceito | 429 (cota) aqui; aceito na AC0 |

- **A decisão da AC0 serve aos agentes:** continuar sem o bloco e, se vier vazio, repetir uma vez com
  "confirmei". Num segundo teste, três execuções por provedor, a continuação direta veio vazia em 1 de
  12 (`openai/gpt-6-luna`, pelo OpenRouter: não é só o Gemini) e com "confirmei" respondeu em 12 de
  12. `continua-*.txt`.
- **O jsonb muda a ordem das chaves.** O conteúdo é o mesmo, mas em Anthropic, Google e OpenAI os
  bytes do pedido mudam (na OpenAI os argumentos vão como texto). Efeito esperado: a primeira chamada
  da continuação pode não aproveitar o cache daquele trecho. Não quebra nada.
- **O Postgres recusa o caractere nulo em jsonb** (`unsupported Unicode escape sequence`). Resultado de
  ferramenta com `\u0000` derrubaria a gravação de `state` e de `content`: ele sai antes de gravar.
- Se `state` guardasse a mensagem como o SDK a devolve, guardaria também o raciocínio, nos blocos e
  nos metadados do provedor. Isso contraria a C28 (P3).

### Ferramentas de controle

- Exceção dentro de um `execute` vai **ao modelo**, com a mensagem crua (`"Error: DETALHE_INTERNO"`).
- `maxSteps` atingido termina com `finishReason = "tool-calls"` e **texto vazio**: o pai receberia
  nada. Com `toolChoice: "none"` no último passo, o modelo escreve o resumo. `laco.txt` ("X").
- Ciclo, profundidade e teto de 12 execuções funcionam como escritos. No teto de profundidade a
  ferramenta de delegar nem é oferecida.

### Fila `agent.run`

| Política | Agrupa mensagens seguidas | Mensagem durante a execução | Duas execuções juntas |
|---|---|---|---|
| `standard` | Não | Cria job | Sim |
| `short` | Sim | Cria job | Não ocorreu no teste, mas nada impede (índice só em `created`) |
| `singleton` | Não | Cria job | Não |
| **`stately`** | **Sim** | **Cria job** | **Não** |
| `exclusive` (usada hoje no projeto) | Sim | **Descarta** | Não |

- Em `stately`, job **sem** `singletonKey` conta como a mesma chave: haveria um só na fila inteira.
- Processo que morre deixa o job ativo até `expireInSeconds` (padrão de 15 minutos), e a conversa fica
  parada até lá.
- O atraso conta da **primeira** mensagem; as seguintes não o estendem.
- `send` devolve `null` quando agrupa. Não é erro.
- O cron dispara alguns segundos depois da virada do minuto (até 20 s no teste).

### Peso e custo

Pior caso da spec: 39 ferramentas de catálogo (11.000 tokens pela régua), 8 sub-agentes,
`passar_para_pessoa` e 24.000 caracteres de instruções.

| Provedor | Ferramentas (42.750 bytes) | Instruções (24.292 bytes) | Fixo por passo |
|---|---|---|---|
| Régua de 3,5 bytes | 12.214 | 6.941 | 19.155 |
| Anthropic (`claude-haiku-5-5`) | **18.476** | 8.489 | **26.965** |
| Google (`gemini-3.5-flash-lite`) | 10.826 | 5.561 | 16.387 |
| OpenAI e OpenRouter (`gpt-6-luna`) | 8.244 | 5.272 | 13.516 |

Execução típica medida: raiz com 10 ferramentas e duas delegações.

| Modelo padrão | Chamadas ao modelo (raiz + filhos) | Tempo | Custo da árvore | Mesmos tokens, preço do modelo forte |
|---|---|---|---|---|
| OpenRouter `openai/gpt-6-luna` | 4 + 2 + 3 | 12,6 s | US$ 0,0022 | – |
| OpenAI `gpt-6-luna` | 5 + 2 + 2 | 9,2 s | US$ 0,0023 | US$ 0,05 (`gpt-6.2-sol`) |
| Google `gemini-3.5-flash-lite` | 3 + 2 + 2 | 13,4 s | US$ 0,0059 | US$ 0,03 (`gemini-helium`) |
| Anthropic `claude-haiku-5-5` | 4 + 4 + 4 | 16,0 s | US$ 0,0076 | US$ 0,15 (`claude-sonnet-5-6`) |

- Sem descontar o cache lido: o custo real é menor.
- **`AGENT_RUN_BUDGET_USD = 1.00` fica.** Sobra muito nos modelos padrão. No pior caso com o
  `claude-sonnet-5-6`, 12 passos só do peso fixo custam US$ 0,65: o teto corta o exagero, não o uso
  normal.
- **`agent_runs_month`:** a spec não fixa número. Mil execuções típicas custam de US$ 2 a US$ 8 nos
  modelos padrão, dado para o seed na AG1.

### Bloco grande

- **Dentro da janela:** 120.212 caracteres (26 mil a 47 mil tokens) com marcas no início, no meio e no
  fim. Os quatro provedores acharam as três, sem aviso.
- **Acima da janela, no OpenRouter:** com três modelos de 8.192 tokens e um texto maior que isso, a
  resposta foi **200, sem aviso**, com 4.096 a 4.845 tokens de entrada e a marca do meio perdida nos três
  (a do início também, em dois). Com `plugins: [{ id: "context-compression", enabled: false }]`, os
  três devolveram **400**. `corte.txt`. O corte vem ligado por padrão em endpoint de até 8.192 tokens
  ([documentação](https://openrouter.ai/docs/guides/features/message-transforms)).
- **Acima da janela, nos diretos:** Anthropic documenta 400, `prompt is too long`
  ([janela de contexto](https://platform.claude.com/docs/en/build-with-claude/context-windows)); a
  OpenAI, erro 400 com `truncation` no padrão. As páginas de Google e xAI não dizem. Lido por resumo.

### Onde `sender_type` é tratado por valor

| Lugar | O que faz hoje | O que a AG8 precisa |
|---|---|---|
| `src/lib/inbox/constants.ts:20` | Lista `contact`, `user`, `device`, `system` | Ganha `agent` |
| `src/db/schema/inbox.ts:208`, `drizzle/0032_caixa_de_entrada.sql:57` | Texto, sem `CHECK` | Nada: não precisa de migration |
| `src/lib/inbox/ingest.ts:243` | Grava `contact` ou `device` | Nada |
| `src/lib/inbox/send.ts:206` | `queueMessage` grava `user`, exige pessoa, assume a conversa sem dono e zera as não lidas | Os quatro pontos viram parâmetro |
| `src/lib/inbox/send.ts:318` | Apaga o eco `device` quando o envio é confirmado | Já serve |
| `src/lib/inbox/send.ts:548` | Reenvio só de `user` | Já serve: o agente não reenvia |
| `src/lib/inbox/media-out.ts:94` | Link de mídia só de `user` | Já serve: a resposta é só texto |
| `src/lib/inbox/views.ts:148,189,219` | Repassa o valor; `sender` fica nulo sem pessoa | Nome do agente |
| `src/components/inbox/inbox-api.ts:123` | Tipo | Segue a lista |
| `src/components/inbox/message-bubble.tsx:245` | "Celular" para `device`; senão o nome da pessoa | **Sem mudança a bolha sai sem autor** |
| `src/components/inbox/message-bubble.tsx:293` | Botão de reenviar só em `user` | Já serve |

**Olham só `direction`, e tratariam o agente como pessoa da equipe:**

- `message-bubble.tsx:60,230,237,264` e `composer.tsx:315` escrevem "Você" na citação.
- `src/lib/inbox/privacy.ts:257,285`: a exportação do titular diz "enviada", sem dizer que foi a máquina.
- `views.ts:147,218`, com a direção da última mensagem na lista.

**Não olham `sender_type`:** tempo real (`notifyInbox`) e retenção (`retention.ts`). Nada a mudar.

Testes que citam os valores: `inbox-api.test.ts`, os `inbox.db.test.ts` dos dois módulos de canal, e em
`tests/db/`: `inbox-helpers.ts`, `inbox-ingest`, `inbox-media-send`, `inbox-retention`, `inbox-send` e
`rls`.

## O que a AC0 mudou, visto daqui

| Decisão da AC0 | O desenho dos agentes continua de pé? |
|---|---|
| Uso do passo interrompido é estimado | **Sim**, com um cuidado: somar por chamada, não por passo (P3) |
| Raciocínio escapa nos metadados | **Sim**, se `state` e `content` também saírem sem metadados do provedor (P3) |
| Continuação sem o bloco, com uma repetição "confirmei" | **Sim**, também em job e com `generateText` (P3) |
| Esforço baixo por padrão; vazio por `length` é erro | **Sim.** Vale para o sub-agente: sem texto, é `subagente_falhou` (P4) |
| Erro antes do primeiro pedaço | **Sim**, no playground e na ação. Em job não há stream |

## Propostas

**Aceitas pelo proprietário em 2026-12-24, as dez.** Na spec, cada uma está marcada **(AG0)**. A P6
também entrou na spec do chat (`docs/specs/assistant-chat/spec-modelo.md`, marcada "(agentes)").

| # | Proposta | Por quê | Onde |
|---|---|---|---|
| P1 | Delegações em série por `toolCallConcurrency: 1`, sem trava única. As leituras do mesmo passo também ficam em série | A trava trava a execução com dois níveis | `spec-execucao.md`, "Sub-agentes" |
| P2 | A releitura aborta o sinal da árvore **e** lança, em `prepareStep` e dentro do `execute`. Erro ao gravar o passo aborta o sinal | Os ganchos engolem exceção | `spec-execucao.md`, "O laço", itens 5 e 6 |
| P3 | Uso somado a cada chamada ao modelo, não no fim do passo. `state` e `content` sem raciocínio, sem metadados do provedor e sem caractere nulo; continuação igual à da AC0 | Uso perdido na parada; C28; erro do Postgres | `spec-execucao.md`, "O laço", "Escrita e exclusão" e "Conteúdo e retenção" |
| P4 | Último passo com `toolChoice: "none"`, para sair texto. Sub-agente sem texto vira `subagente_falhou`. Ferramenta de controle nunca lança | O pai receberia vazio, ou detalhe interno | `spec-execucao.md`, "O laço" e "Sub-agentes" |
| P5 | Fila `agent.run` com política `stately`, `singletonKey` obrigatória em todo job, chave própria na continuação e `expireInSeconds` = `AGENT_RUN_TIMEOUT_S` mais 60 s | A `exclusive` perde mensagem do contato | `spec-automacao.md`, "Jobs" |
| P6 | Módulo `openrouter` desliga `context-compression`. O executor recusa antes de enviar o que não cabe na janela do modelo (`AI_CONTEXT_TOO_LONG`) | Corte silencioso confirmado | `spec.md`, "Impacto no assistente de chat"; toca a camada de modelo do item 2 |
| P7 | Estimativa de peso e de custo do agente com 2,3 bytes por token na Anthropic. A régua de 3,5 segue nos tetos do catálogo do MCP | Lá a régua acerta só dois terços do peso das ferramentas | `spec.md`, "Costura para o item 4" |
| P8 | Divisor de texto escrito do zero | Código do LangChain sem crédito no Mastra | `spec-referencias.md`, "Licenças"; `spec-conhecimento.md` |
| P9 | Aceitar e registrar o limite: processo que cai entre o commit e o ouvinte perde aquele disparo. A conversa fica na fila da equipe, e a próxima mensagem dispara | Falha para o lado seguro; cobrir pediria varredura de conversas | `spec-automacao.md`, "Entrada da fila" |
| P10 | A AG8 ganha quatro pontos: autor na bolha, "Você" nas citações, exportação do titular e direção na lista | Sem isso a máquina aparece como pessoa | `spec-automacao.md`, "Na caixa de entrada" |

**Recomendação:** aceitar as dez. P1, P2, P3 e P5 corrigem falhas reproduzidas. P6 é a única que muda
outra spec (a do chat), em uma linha.

## O que depende de chave

Só a **xAI direta**: a chave salva é recusada (400, "Incorrect API key", nas rotas `/v1/api-key`,
`/v1/models` e `/v1/responses`). A AC0 já a tinha adiado por decisão do proprietário. Com uma chave
válida em `AI_XAI_API_KEY`, na raiz do repositório, no PowerShell:

```powershell
git worktree add .claude/worktrees/proto-ag0 proto/ag0
```

```powershell
Push-Location .claude/worktrees/proto-ag0; npm ci; Pop-Location
```

```powershell
docker run -d --name ag0-prova-pg -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:15481:5432 postgres:16-alpine
```

```powershell
Push-Location .claude/worktrees/proto-ag0; npx tsx --env-file=../../../.env.local proto/ag0/real.ts xai; Pop-Location
```

```powershell
docker rm -f -v ag0-prova-pg
```

O comando cobre os itens 1, 2, 4, 5, 6, 11 e 13 na xAI, imprime só medidas e nunca a chave, e custa
menos de US$ 1 (estimativa).

## O que não foi conferido

- **xAI direta**, em tudo que depende de provedor.
- **Entrada acima de 1 milhão de tokens** nos provedores diretos (custo). Vale a documentação.
- **`gemini-helium` sem o bloco de raciocínio**, por cota (429). A AC0 o viu aceito.
- **O efeito da ordem das chaves no cache:** deduzido dos bytes do pedido, não medido no custo.
- **Uma execução com ferramentas do Bizu:** o núcleo de ferramentas não existe; as da prova são de
  mentira. O custo típico muda com o tamanho real das respostas.
- **A segunda leitura das fontes de provedor** (`spec-plano.md`, "Fontes") coube só às páginas de janela
  de contexto e corte, e por resumo. As de treino, vetores, arquivos e lote não foram relidas aqui.

## Textos para a sessão principal aplicar

Não aplicados aqui, para não colidir com as sessões paralelas.

**`docs/context/status.md`**, no item "Agentes, sub-agentes, base de conhecimento e ajuste por
exemplos", trocar "; e o inventário **AG0** (o laço e a delegação na versão instalada do AI SDK)." por
um ponto final e, antes de "**Pendente:**", incluir:

> **AG0 feita** (2026-12-24, `docs/specs/agentes/ag0-inventario.md`): sub-agente como ferramenta, parada
> e orçamento da árvore, espera por decisão, fila e ouvinte da ingestão provados, com turnos reais em
> Anthropic, OpenAI, Google e OpenRouter; execução típica de US$ 0,002 a 0,008 nos modelos padrão. **Dez
> propostas à espera do proprietário**, entre elas série por `toolCallConcurrency: 1`, política
> `stately` na fila `agent.run` e o corte silencioso do OpenRouter desligado. Falta a xAI direta (chave
> recusada).

**`docs/context/INDEX.md`:** nada a mudar. O índice da spec já aponta o inventário.
