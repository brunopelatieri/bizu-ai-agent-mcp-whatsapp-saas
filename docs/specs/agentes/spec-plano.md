# SPEC, parte 8: plano, inventário, testes e roteiro manual

- **Índice:** `spec.md`.
- A primeira versão é o plano inteiro (PA2). As fases continuam pequenas e em ordem: cada uma
  termina com `npm run lint`, `npm run typecheck`, `npm test`, `npm run test:db` e `npm run
  build`, e com o arquivo de contexto do domínio atualizado.

## Dependências das outras specs

Nenhuma fase desta spec roda sem a camada de modelo do item 2. O que cada fase precisa:

| Fase daqui | Precisa de | Se ainda não existir |
|---|---|---|
| AG1 | `ai_model`, `resolveModel`, `hasFeature` (AC1) | AG1 espera AC1 |
| AG2 | `streamModel`, `generateModel`, `ai_usage` (AC1); `src/lib/tools/` com principal, `runTool`, `selectTools` e as ferramentas de consulta, mais a coluna `audit_log.via` (M1a em parte, M1b, M2 a M4, como AC3 pede); `toAiSdkTools` (AC3) | O núcleo de ferramentas pode nascer aqui, igual ao que a AC3 descreve para o chat |
| AG3 | `tool_confirmation`, `confirmByClick` (M5, AC4); `tool_approval`, `decideApproval`, `withAuditOrigin` (M6, AC5) | AG3 espera |
| AG5 | O motor do turno do chat (AC2 a AC4) | Sem o chat, AG5 entrega só a ação na tela |
| AG8 | A caixa de entrada (feita) e os canais (feitos) | – |
| KB1 | `src/lib/ai/` (AC1) | KB1 espera AC1 |
| KB2 | `src/lib/tools/` (M2) | KB2 entrega a rota e a tela "testar busca"; a ferramenta entra quando o núcleo existir |

## Fases

O modelo de cada fase é sugestão do custo-benefício, para o proprietário decidir. Regra geral
usada: Sonnet para cadastro, tela e job simples; Opus onde um erro vira falha de segurança ou
de dinheiro; a revisão de segurança sempre em um modelo diferente do que escreveu o código.

| Fase | Nome | Depende de | Entrega | Verificação | LLM |
|---|---|---|---|---|---|
| AG0 | **Inventário e prova** (sem código de produto) | Resultado da AC0 | Protótipo descartável em branch que não é mesclado; respostas da lista "O que a AG0 precisa provar" em `docs/specs/agentes/ag0-inventario.md`; ajuste desta SPEC com o que mudar | Cada item com resposta e evidência | Opus: é leitura de código de terceiros e julgamento; um erro aqui contamina todas as fases |
| AG1 | **Cadastro** | AG0, AC1 | `agent`, `agent_version`, `agent_tenant_setting`, `agent_usage_month`; `definition.ts`, lojas, `validate.ts`, `reach.ts`; rotas do cadastro e da configuração; permissões `agent:*`; features e limites; termo; lista, editor (sem teste) e configuração; as rotas de `/api/agents/*` na lista negra do núcleo, quando ele existir; `src/lib/lgpd/agent-data.ts`; `check:module-removal -- agents` | `agents/definition.test.ts`, `validate.test.ts` (ciclo, profundidade, credencial, regras de `external` menos a de base, que entra na KB2), `tests/db/agent-crud.test.ts`, `agent-isolation.test.ts`, `agent-limits.test.ts`, `tools/blocked-routes.test.ts` ampliado; roteiro 1 a 3 e 20 | Sonnet: cadastro com regras claras; `/security-review` no fim |
| AG2 | **Execução com pessoa e playground em simulação** | AG1, AC3 | `composeRun`, executor, árvore, releitura; `dryRun`, `only`, `audience`, `external` e `run` no núcleo; propósitos novos em `ai_usage`; `agent_run`, `agent_run_step`; rota do playground, parar, execuções; fila `agent.sweep` (execução órfã e poda); teste e "o que vai ao modelo" | `agents/compose.test.ts`, `runner.test.ts` (cada parada), `tools/dry-run.test.ts`, `tests/db/agent-rbac.test.ts`, `agent-budget.test.ts`, `agent-read-only.test.ts`, `agent-impersonation.test.ts`, `agent-data.test.ts`; roteiro 4, 5, 6, 7 e 19 | Opus + `/security-review`: é onde nasce o caminho de permissão |
| AG3 | **Escrita por clique e exclusão com aprovação** | AG2, AC4, AC5 | `confirmByClick` para a origem `agent`; `decisions.ts`; rotas de confirmar, aprovar, recusar e continuar; `state`; modo real do playground | `tools/confirmation.test.ts` ampliado (código nunca vale com `via: "agent"`); `tests/db/agent-decisions.test.ts`; roteiro 8 | Opus + `/security-review` |
| AG4 | **Sub-agentes** | AG2 | `control-tools.ts` (delegar), `controlTools` no adaptador, árvore com orçamento comum, só leitura no filho, rastro e tela da árvore | `agents/subagent.test.ts`, `tree.test.ts`, `tests/db/agent-subagent-access.test.ts`, `agents/injection.test.ts`; roteiro 9 | Opus + `/security-review`: escalada por delegação |
| AG5 | **No chat e na tela** | AG3, AC4 | `registerTurnComposer`, `ai_thread.agent_id`, `chat-composer.ts`; `POST /api/agents/run`, `runAgent`, `<AgentAction>`; componentes de mensagem em `src/components/ai/` | `tests/db/agent-chat.test.ts` (as regras do chat valem; sem conteúdo no registro; sem o módulo a conversa é só leitura), `agents/run.test.ts` (sem pessoa recusa); roteiro 10 e 11 | Sonnet, com `/security-review` em Opus |
| AG6 | **Modelos da plataforma e agentes em código** | AG2, AG5 | Linhas de plataforma em `agent`; `/api/admin/agents/*` e `/admin/agentes`; cópia de modelo; `defineAgent`, `catalog/`, ajustes em `platform_setting`; receita do desenvolvedor | `agents/define-agent.test.ts` (chave repetida, ciclo, ferramenta inexistente derrubam a subida), `tests/db/agent-templates.test.ts` (modelo não roda em organização; cópia é independente); roteiro 21 | Sonnet |
| AG7 | **Sem pessoa** | AG3 | `agent_trigger`; armar, pausar, desarmar; responsável; `autonomous`, `unattended` e prazo por origem no núcleo; fila de decisões; autonomia (rota e tela); agenda; eventos; filas `agent.run` e `agent.schedule`, e as tarefas de automação da `agent.sweep`; "Em meu nome" | `tests/db/agent-autonomy.test.ts`, `agent-responsible.test.ts`, `agent-trigger-reach.test.ts`, `agent-events.test.ts` (ação de agente não emite), `agent-schedule.test.ts` (dois processos, um disparo), `agent-decisions.test.ts` ampliado; roteiro 15, 16 e 17 | Opus + `/security-review`: a parte mais sensível |
| AG8 | **Resposta automática no WhatsApp** | AG7; KB2 para ser útil | Execução com `audience = external`; `agent_reply_channel`, `agent_conversation_state`; ouvinte da ingestão; travas de antes e de depois; horário de atendimento; `sendAgentReply` e `sender_type = agent`; passagem para pessoa; telas da caixa de entrada, com os quatro pontos da P10 (autor na bolha, citação, exportação do titular e direção na lista); termo | `tools/audience.test.ts`, `agents/reply-delivery.test.ts`, `agents/reply-hours.test.ts`, `tests/db/agent-reply.test.ts` (cada trava, uma mensagem por execução, corrida com uma pessoa assumindo); roteiro 18, com um número de teste | Opus + `/security-review`; os modelos do termo e do aviso são redigidos nesta fase (PA14) |
| KB0 | **Inventário do banco e dos vetores** (sem código de produto) | – | Respostas da lista "O que a KB0 precisa provar" em `docs/specs/agentes/kb0-inventario.md` | Cada item com medida | Sonnet para as medições; Opus para a decisão de imagem e de biblioteca |
| KB1 | **Bases e ingestão** | KB0, AC1 | Imagem própria (`postgres:16-alpine` com o pgvector compilado, PA15), o build dela nos dois `compose` e no CI, e `init.sql`; `knowledge_*`; `embedModel` e `createEmbeddingModel`; `ai_model.kind = embedding`; extração, trechos, job `knowledge.ingest`; rotas e telas de base e documento; as rotas de `/api/knowledge/*` na lista negra do núcleo; LGPD; `check:module-removal -- knowledge` | `knowledge/chunk.test.ts`, `extract.test.ts`, `tests/db/knowledge-ingest.test.ts` (idempotência, documento repetido, base cheia), `ai/embed.test.ts` (uso ausente não vira `NaN`); a suíte de banco inteira (`npm run test:db`) passando na imagem própria, e os tempos de busca da KB0 refeitos nela; um volume criado na imagem atual sobe na nova sem `REINDEX` e com `bt_index_check` limpo; roteiro 12, primeira metade, e 20 | Sonnet, com `/security-review` em Opus (upload e extração) |
| KB2 | **Busca e ferramenta** | KB1, M2 | `search.ts`, rota, conjunto `conhecimento` e as duas ferramentas, citação, "testar busca", uso no chat e no agente | `tests/db/knowledge-isolation.test.ts`, `knowledge/search.test.ts` (falha diferente de vazio; limiar), `tools/registry.test.ts` (41 ferramentas, peso); roteiro 12, segunda metade | Sonnet, com `/security-review` em Opus (isolamento) |
| KB3 | **Troca do modelo de vetores** | KB2 | `reindex.ts`, job `knowledge.reindex`, rotas e diálogo | `tests/db/knowledge-reindex.test.ts` (busca durante a troca; documento novo com dois vetores; cancelar) | Sonnet |
| EV1 | **Exemplos** | AG2 | `agent_example`, rotas, bloco de exemplos no `composeRun`, aba Exemplos, "virar exemplo" | `agent-tuning/examples.test.ts` (só aprovado entra; teto de 8 e de 6.000 caracteres; hash na execução); roteiro 13 | Sonnet |
| EV2 | **Avaliação e comparação** | EV1, AG4 | `agent_eval_*`, checagens, juiz opcional, fila `agent.eval`, comparação, aviso de publicação | `agent-tuning/checks.test.ts`, `judge.test.ts`, `tests/db/agent-eval.test.ts` (sempre simulação; lote recusado sem saldo); roteiro 14 | Sonnet |
| EV3 | **Exportação JSONL** | EV1 | Rota de exportação, dois formatos, diálogo com os avisos | `agent-tuning/export.test.ts` (só aprovados; formato válido) | Haiku ou Sonnet: transformação simples, com teste de formato |

**Ordem recomendada:** AG0, AG1, AG2, KB0, KB1, KB2, AG3, AG4, EV1, EV2, AG5, AG6, AG7, AG8,
KB3, EV3. Depois da AG2 já existe algo útil (criar e testar um agente que consulta); depois da
KB2, um agente que responde com os documentos da organização.

**Revisão de segurança do desenho:** feita em 2026-12-24, em Opus, só leitura, antes de
qualquer código. 19 achados, nenhum crítico, todos tratados no texto (`spec.md`, "Revisão de
segurança do desenho"). O que ela acrescentou às fases: `src/lib/privacy/patterns.ts` nasce na
AG1; a regra de leitura do conteúdo (A41), `pending_args` e a exclusão ligada à conversa, na
AG2 e na AG3; os retratos do gatilho (A40), `assertResponsible` e o interruptor da plataforma
nas travas, na AG7; a audiência imposta, o teto de execuções por conversa e a regra de
endereços e contatos (A42), na AG8; a extração fora da thread principal e o filtro de documento
sinalizado, na KB1 e na KB2.

## O que a AG0 precisa provar

Sem código de produto. Protótipo descartável, com os pacotes na versão exata que a AC0 fixou.

**Respondido em 2026-12-24:** `ag0-inventario.md`, com turnos reais em Anthropic, OpenAI, Google e
OpenRouter. A xAI direta recusou a chave e foi adiada pelo proprietário. As mudanças de
desenho P1 a P10 foram aceitas por ele no mesmo dia e estão na spec, marcadas **(AG0)**.

| # | Pergunta | Se a resposta for não |
|---|---|---|
| 1 | Uma ferramenta de controle cujo `execute` chama `generateModel` (o sub-agente) recebe o `abortSignal` e devolve o uso separado do pai? | O executor roda o filho fora do `execute`, em dois tempos: o laço do pai para, o filho roda, o pai continua |
| 2 | Com várias chamadas de ferramenta no mesmo passo, dá para rodar as delegações em série? | Uma delegação por passo; as outras devolvem "delegue de novo no próximo passo" |
| 3 | O ponto de releitura antes de cada passo consegue **abortar** o laço? A leitura do código do AI SDK indica que os ganchos de início e de fim de passo engolem erro | A releitura aborta pelo `abortSignal`, não por exceção |
| 4 | As mensagens de uma execução parada serializam em `state` e voltam iguais, por provedor, também com raciocínio ligado? | A continuação roda com o raciocínio desligado (a mesma saída que o chat previu) |
| 5 | Uma ferramenta que devolve "pendente" para o laço em todos os provedores? (é a pergunta da AC0; aqui, repetida com `generateModel`) | O executor corta no passo, por `maxSteps` dinâmico |
| 6 | O peso de instruções mais ferramentas com 8 sub-agentes e três conjuntos cabe na folga de cada provedor? | Teto de sub-agentes e de ferramentas por agente baixa |
| 7 | pg-boss 12.38.1: `singletonKey` com atraso (o agrupamento de mensagens), `retryLimit: 0` e cron de um minuto se comportam como a SPEC descreve? Com qual **política de fila** o `singletonKey` é único, e nela a mensagem que chega durante a execução ainda cria job novo? | Agrupamento por coluna de estado (`last_inbound_seen_at`), sem depender do `singletonKey` |
| 8 | O `AfterCommit` do tratador de mensagem recebida roda depois do commit, e uma falha do ouvinte não derruba a ingestão? | O ouvinte entra pela leitura de `channel_event` em job próprio |
| 9 | Onde o código trata `sender_type` por valor (visões, tempo real, retenção, exportação, reenvio)? Lista completa | Cada lugar entra nos pontos de contato da AG8 |
| 10 | A tela consegue ler o protocolo de stream sem o módulo do chat instalado? | O módulo `agents` passa a depender do chat, e a tabela de módulos diz isso |
| 11 | Quanto custa uma execução típica (6 passos, 2 delegações) nos modelos padrão? | `AGENT_RUN_BUDGET_USD` e `agent_runs_month` do seed são recalibrados |
| 12 | A licença do trecho de divisão de texto do Mastra (e de terceiros embutidos nele) permite portar com atribuição? | O algoritmo é escrito do zero (é pequeno) |
| 13 | O que cada provedor devolve quando a entrada tem um bloco "dado de terceiro" grande: há corte silencioso? | Corte próprio, antes de enviar, com aviso no passo |

## O que a KB0 precisa provar

| # | Pergunta | Se a resposta for não |
|---|---|---|
| 1 | Existe imagem do pgvector estável para o Postgres 16? A decisão é ficar na 16 (PA15). **Respondida na KB0:** existe, mas é Debian; a PA15 foi revista para imagem própria sobre Alpine | Subir o Postgres para 17 na mesma mudança, com o roteiro de `pg_dump` e restauração |
| 2 | `CREATE EXTENSION` no `init.sql` funciona em volume novo, e o passo manual em volume existente, em desenvolvimento, CI e produção? | Documentar por ambiente; o CI ganha um passo |
| 3 | Drizzle 0.45.4 tem o tipo `vector` e gera a migration? O operador `<=>` sai por `sql` sem perder os parâmetros? | Coluna por `customType`, consulta em SQL escrito à mão em `chunk-store.ts` |
| 4 | Quanto tempo leva a busca exata com 20.000 e com 100.000 trechos de 1536, com RLS, na VPS de referência? | Teto por base baixa, ou o índice aproximado entra já, com busca iterativa |
| 5 | Qual biblioteca de PDF: licença, sem binário nativo, tempo e memória, comportamento com PDF malformado? Ela roda em worker thread com `resourceLimits`, e `terminate` a interrompe no meio de um PDF que trava? | PDF sai da primeira versão; ficam texto, CSV e JSON. Se só não roda em worker thread, processo filho |
| 6 | Vetores pelos três caminhos (OpenRouter, OpenAI, Google) em 1536 dimensões, com a contagem de uso? | Sem o OpenRouter, PA8 volta ao proprietário |
| 7 | Qualidade em português: 30 perguntas sobre 3 documentos reais, por caminho. Qual limiar, tamanho de trecho e sobreposição? | Os números da SPEC mudam; se nenhum caminho passar, a busca híbrida entra na primeira versão |
| 8 | O trecho de 1.600 caracteres cabe no limite de entrada de cada modelo (o `gemini-embedding-001` aceita 2.048 tokens)? | Trecho menor para aquele modelo |
| 9 | O backup e a restauração do projeto funcionam com a extensão e com as tabelas de vetores? | O guia de backup ganha o passo |
| 10 | `halfvec` (metade do tamanho) perde qualidade mensurável? | Fica `vector` |

## Testes

Unitários ao lado do código (`*.test.ts`); os de banco em `tests/db/`, com o Postgres do Docker
(que passa a ter pgvector). **Nenhum teste chama provedor real**: usam o modelo de mentira da
camada de modelo (`src/lib/ai/testing.ts`, do item 2) e a API de mentira do núcleo de
ferramentas (`src/lib/tools/testing.ts`). Vetores de teste são determinísticos (função do
texto).

| Arquivo | Prova |
|---|---|
| `src/lib/agents/definition.test.ts` | Schema, tamanhos, hash estável, regras de `external` |
| `src/lib/agents/validate.test.ts` | Ciclo com o caminho, profundidade, ferramenta inexistente, credencial nas instruções |
| `src/lib/privacy/patterns.test.ts` | Cada padrão com casos que batem e que não batem (CPF e CNPJ com dígito, cartão por Luhn, credenciais); texto enorme não trava |
| `src/lib/agents/outbound-text.test.ts` | Endereço sem esquema, subdomínio fora da lista, letra parecida, `usuário@host`, IP, porta; telefone com e sem máscara, e-mail, CPF, CNPJ e UUID fora de `allowedContacts`; data, CEP e valor não batem |
| `src/lib/agents/compose.test.ts` | Ordem dos blocos; acesso como interseção; nada no pedido alarga; modo errado é recusado |
| `src/lib/agents/runner.test.ts` | Cada parada (texto, passos, chamadas, escritas, pendência, orçamento, tempo, cancelamento); registro em todo desfecho; `maxRetries: 0` |
| `src/lib/agents/tree.test.ts` | Orçamento, tempo e cancelamento comuns; 12 execuções; série |
| `src/lib/agents/subagent.test.ts` | Filho sem histórico nem instruções do pai; retorno como dado; falha estruturada; só leitura |
| `src/lib/agents/injection.test.ts` | Texto hostil em resultado de ferramenta, de sub-agente e de busca não muda ferramentas, destino nem acesso |
| `src/lib/agents/reply-hours.test.ts` | Dentro e fora da janela nos três modos; borda do minuto; fuso diferente do servidor; virada do horário de verão; janela que cruza a meia-noite e fuso inválido são recusados |
| `src/lib/agents/reply-delivery.test.ts` | Vazio, longo, link e contato fora da lista, identificação na primeira (resposta ou passagem), texto fixo na passagem, passagem que não sai quando uma pessoa já respondeu |
| `src/lib/agents/define-agent.test.ts` | Chave repetida, ciclo e ferramenta inexistente derrubam a subida |
| `src/lib/agents/run.test.ts` | `runAgent` sem pessoa é recusado; `subject` de tipo diferente do declarado é recusado |
| `src/lib/tools/dry-run.test.ts`, `audience.test.ts`, `confirmation.test.ts` | As mudanças no núcleo |
| `src/lib/tools/blocked-routes.test.ts`, `registry.test.ts` (dos itens 1 e 2, ampliados) | Rotas dos agentes e das bases na lista negra; 41 ferramentas, escritas à mão, e o peso do conjunto `conhecimento` |
| `src/lib/ai/embed.test.ts` | Vetores pelos três caminhos com o provedor de mentira; uso ausente vira estimativa, nunca `NaN`; paralelismo limitado |
| `src/lib/knowledge/chunk.test.ts`, `extract.test.ts`, `search.test.ts` | Trechos, extração com guardas, falha diferente de vazio |
| `src/lib/agent-tuning/checks.test.ts`, `examples.test.ts`, `judge.test.ts`, `export.test.ts` | Checagens, bloco de exemplos, juiz indicativo, formatos |
| `tests/db/agent-crud.test.ts`, `agent-isolation.test.ts`, `agent-limits.test.ts` | Cadastro, dois tenants em toda rota com id, limites com ausente valendo 0 e corrida |
| `tests/db/agent-rbac.test.ts` | Ferramenta × papel: quem não tem a permissão não recebe a ferramenta, e a rota recusa |
| `tests/db/agent-subagent-access.test.ts` | Filho nunca vê o que o pai não vê |
| `tests/db/agent-decisions.test.ts` | Dono, argumentos de `pending_args` (e não do conteúdo mascarado), estado, validade, uso único, principal recusado, acesso recalculado, falha não vira "feito"; pausar, desarmar e arquivar cancelam a pendência; clique com gatilho não armado é recusado |
| `tests/db/agent-run-visibility.test.ts` | Conteúdo só para a pessoa e o owner; `agent:manage` recebe os campos nulos; promover execução alheia é 404; `DELETE …/content` |
| `tests/db/agent-trigger-definition.test.ts` | Publicar, mexer em exemplo aprovado, trocar versão de sub-agente e liberar autonomia: outra pessoa pausa, o responsável atualiza o retrato; a conferência antes da execução pega o que o ato não pegou |
| `tests/db/agent-platform-switch.test.ts` | Desligado: nada começa, o passo seguinte aborta, a resposta automática não sai, o clique é recusado, recusar e desligar continuam; religado: gatilho volta sem armar |
| `tests/db/agent-autonomy.test.ts` | Sem liberação, fila; com liberação, direto; `configure` e `delete` nunca; com pessoa, sempre clique |
| `tests/db/agent-responsible.test.ts`, `agent-trigger-reach.test.ts` | Pausas por pessoa (um caso por código de recusa de `requireAuth` e de `requireTenant`; owner rebaixado em `inbox_reply`) e por alcance |
| `tests/db/agent-events.test.ts`, `agent-schedule.test.ts` | Sem laço de eventos; um disparo por horário |
| `tests/db/agent-reply.test.ts` | Cada trava; destino fixo; uma mensagem por execução; corrida com pessoa; limite mensal; versão `internal` publicada não responde (o gatilho pausa); teto de execuções por conversa; recusa por conteúdo não soma em `consecutive_failures` |
| `tests/db/agent-budget.test.ts`, `agent-read-only.test.ts`, `agent-impersonation.test.ts` | Tetos; `read_only` no job; personificação |
| `tests/db/agent-chat.test.ts`, `agent-templates.test.ts` | Chat com agente; modelos da plataforma |
| `tests/db/agent-data.test.ts` | Exportar, apagar e podar, com as três variáveis fora; excluir cliente, conversa e mensagens por retenção apaga o conteúdo das execuções ligadas; `pending_args` anulado em todo desfecho |
| `tests/db/knowledge-ingest.test.ts`, `knowledge-isolation.test.ts`, `knowledge-reindex.test.ts` | Ingestão (com o limite diário), isolamento (lista de bases vazia devolve nada, também com `via: "assistant"`; documento sinalizado fora da busca externa, antes e depois de a base virar `external`), troca de modelo |
| Teste de transação | Nenhuma chamada a `streamModel`, `generateModel`, `embedModel` ou `runTool` acontece dentro de um `withTenant` (provado com o modelo de mentira conferindo o contexto) |
| `tests/db/agent-eval.test.ts` | Lote em simulação, saldo, comparação |
| Teste de arquitetura | `src/lib/agents/` e `src/lib/knowledge/` não importam `ai`, `@ai-sdk/*`, pacote de provedor, `src/lib/mcp/` nem `src/lib/ai-chat/`; `catalog/conhecimento.ts` segue as regras do núcleo |

## Roteiro manual

Refeito antes de cada versão do template, com um provedor real e uma organização de teste,
guardado em `docs/specs/agentes/roteiro-manual.md` quando existir código.

1. Como owner, ligar os agentes em `/app/configuracoes/agentes`: termo, senha. Conferir que
   um membro comum passa a ver "Agentes".
2. Criar um agente do zero (depois da AG6, também outro a partir de um modelo).
3. Escrever as instruções e marcar ferramentas de consulta de clientes.
4. Testar no playground, em simulação: ver passos, ferramentas, tokens e custo.
5. Publicar. Conferir a versão 1. **Os passos 2 a 5 em menos de 10 minutos.**
6. Editar o rascunho e conferir que quem usa o agente ainda recebe a versão 1. Publicar a 2,
   comparar as duas, voltar a 1 para o rascunho.
7. Com um papel personalizado que tem `agent:manage` e **não** tem permissão de editar
   clientes, testar no playground um agente que edita: a ferramenta não aparece, e a resposta
   diz que não pode. Depois da AG5, repetir como membro comum, pelo chat.
8. Ligar "criar e editar" no teto. No playground, modo real: pedir uma edição, ver o cartão,
   confirmar; pedir uma exclusão, ver a aprovação. Baixar o teto com um cartão aberto e
   clicar: recusa.
9. Criar um segundo agente e usá-lo como sub-agente. Ver a árvore e o custo somado. Tentar
   fechar um ciclo: recusa com o caminho. Tentar fazer o sub-agente gravar: não tem a
   ferramenta.
10. Abrir uma conversa no chat com o agente; conferir cartões, cota e que a execução não
    guarda conteúdo.
11. Usar o botão de ação na tela de um cliente; ler o aviso de visibilidade.
12. Criar uma base, enviar um PDF e um texto, esperar "pronto", testar a busca, perguntar ao
    agente e ver "Fontes". Excluir o documento e repetir a pergunta: sem trecho. Enviar um PDF
    digitalizado: falha com o motivo.
13. Cadastrar três exemplos, aprovar dois, conferir no "o que vai ao modelo" que só os dois
    entraram.
14. Cadastrar cinco casos de teste, rodar o lote, mudar as instruções para piorar um caso,
    tentar publicar: aviso "não avaliada". Rodar de novo e comparar: a regressão aparece.
15. Armar um gatilho de agenda: ver o alcance, a frase de responsabilidade e a senha. Esperar
    a execução. Ver a decisão pendente em "Em meu nome" e confirmar.
16. Como owner, liberar uma ferramenta de criação. Rodar de novo: a criação acontece sozinha,
    e a auditoria mostra "via agente, em nome de".
17. Remover o responsável da equipe: o gatilho pausa com o motivo. Armar com outra pessoa,
    publicar uma versão com uma ferramenta nova: pausa por alcance.
18. Ligar a resposta automática em um número de teste. Escrever de um telefone: a resposta
    chega com a identificação. Assumir a conversa: o agente cala. Devolver à fila: volta.
    Pedir um link de fora ou um telefone que não está na lista: passa para uma pessoa. Passar
    do teto: passa para uma pessoa. Escrever sem parar por alguns minutos: o teto de execuções
    da conversa passa para uma pessoa.
18a. Com outra conta que tem `agent:manage`, publicar uma versão nova do agente da resposta
    automática: o gatilho pausa e o número para de responder. Abrir "Execuções" com essa conta:
    o conteúdo das execuções do owner não aparece.
19. Pôr a organização em somente leitura: nada roda, nenhum modelo é chamado; desligar o
    recurso e pausar gatilho funcionam.
20. Subir sem `AGENTS_ENABLED` e sem `KNOWLEDGE_ENABLED`: rotas em 404, menus somem,
    exportação e exclusão de dados continuam trazendo e apagando o que existia.
21. No `/admin`: publicar um modelo, escolher o modelo de um agente do sistema, ver o uso por
    organização. Desligar o interruptor geral: nenhum agente roda em nenhuma organização;
    religar: os gatilhos voltam sem armar de novo.

## Fontes

Lidas em 2026-12-24. As páginas de provedor foram lidas **por resumo**, não pelo texto cru:
números críticos pedem segunda leitura na fonte, e a AG0 e a KB0 a fazem.

- Fine-tuning da OpenAI encerrado: `developers.openai.com/api/docs/deprecations`.
- Gemini API sem fine-tuning: `aistudio.google.com/docs/model-tuning`. Vetores do Gemini:
  `aistudio.google.com/docs/embeddings`.
- Vertex AI, treino supervisionado: `docs.cloud.google.com/vertex-ai/generative-ai/docs/models/
  gemini-supervised-tuning`.
- Anthropic, vetores e arquivos: `platform.claude.com/docs/en/build-with-claude/embeddings` e
  `…/files`.
- xAI: `docs.grok.com/docs/models` e `api.x.ai/api-docs/openapi.json`.
- OpenRouter, vetores: `openrouter.ai/docs/api-reference/embeddings/create-embeddings`.
- OpenAI, vetores: `developers.openai.com/api/docs/guides/embeddings`.
- pgvector: `github.com/pgvector/pgvector` (README) e `hub.docker.com/r/pgvector/pgvector`.
- Pacotes: `registry.npmjs.org/ai/latest` (7.1.20) e
  `registry.npmjs.org/@openrouter/ai-sdk-provider/latest` (3.1.0).
- Código lido: `E:\Documentos\0004_GitHub\ai`, `mastra`, `assistant-ui`, `CopilotKit`, e os
  projetos `app-nexwei` e `zap-crm-br-client` (`spec-referencias.md`).
