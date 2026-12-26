# SPEC, parte 2: execução (principal, laço, sub-agentes, playground, chat e ação)

- **Índice:** `spec.md`. **Fases:** AG2 (execução e playground em simulação), AG3 (escrita por
  clique), AG4 (sub-agentes), AG5 (chat e ação na tela).
- **Pasta:** `src/lib/agents/`. Sem pessoa presente: `spec-automacao.md`.

## Arquivos

| Arquivo | Responsabilidade |
|---|---|
| `compose.ts` | `composeRun`: o **único** montador de uma execução, para todos os modos (A5) |
| `principal.ts` | Monta o `ToolPrincipal` e o `ToolAccess` da execução |
| `runner.ts` | O laço: chama `streamModel` ou `generateModel`, registra passos, aplica limites e paradas |
| `run.ts` | `runAgent` (em processo, com pessoa) e `continueRun` |
| `tree.ts` | A árvore de uma execução: profundidade, contagem, orçamento, tempo e cancelamento comuns |
| `control-tools.ts` | Ferramentas de controle do laço: `delegar_<alias>` e `passar_para_pessoa` |
| `recheck.ts` | Releitura antes de cada passo e de cada ferramenta |
| `decisions.ts` | Confirmar, aprovar e recusar pendências de uma execução, pelo núcleo |
| `run-store.ts` | **Único** leitor e escritor de `agent_run` e `agent_run_step` |
| `chat-composer.ts` | O compositor registrado no motor do turno do chat |
| `instructions.ts` | Os blocos de instrução do agente |

Regra de import, provada por teste de arquitetura: `src/lib/agents/` não importa `ai`,
`@ai-sdk/*`, nenhum pacote de provedor, `src/lib/mcp/` nem `src/lib/ai-chat/`. Fala com o
modelo por `src/lib/ai/` e com os dados por `runTool` (A11). O chat chama o compositor por
registro, não por import.

## Em nome de quem

Toda execução tem **uma pessoa**. Não existe execução "do sistema".

| Modo | Pessoa do principal | Presente | Simulação | Escrita | Onde roda |
|---|---|---|---|---|---|
| `playground` | Quem testa | sim | **sim, por padrão** | Simulada; em modo real, clique | Requisição |
| `chat` | Quem conversa | sim | não | Clique (regras do chat) | Requisição, pelo motor do chat |
| `action` | Quem clicou no botão | sim | não | Clique | Requisição |
| `trigger` | O responsável do gatilho | não | não | Fila de decisão, ou direto se liberada (A15) | Job `agent.run` |
| `eval` | Quem iniciou a avaliação | não (lote) | **sempre** | Simulada | Job `agent.eval` |

```ts
// src/lib/agents/principal.ts
const principal: ToolPrincipal = {
  via: "agent",
  viaId: run.id,                               // a execução; a filha tem o id dela
  userId,                                      // a pessoa da tabela acima
  scope: "tenant",
  tenantId,
  budgetKey: attended ? `user:${userId}:${tenantId}` : `user:${userId}:${tenantId}:auto`,
  dryRun: run.dryRun || undefined,             // Impacto no MCP, item 4
  unattended: attended ? undefined : true,     // item 3: o prazo da pendência é o da fila
  run: { runId: run.id, rootRunId, knowledgeBaseIds, audience, subject },   // item 8: contexto, não autoridade
};
```

- **`budgetKey` com pessoa é a mesma do chat.** Os limites do núcleo (escritas por minuto,
  pedidos pendentes, exclusões por hora) contam por pessoa e organização: abrir execuções novas
  não zera limite nenhum. Sem pessoa, a chave tem o sufixo `:auto`: o que roda sozinho em nome
  de alguém tem a conta dele, separada do que a pessoa faz à mão.
- **Modo `chat`:** o principal é o que o chat monta (`via: "assistant"`, `viaId` da conversa),
  com o campo `run` preenchido, e o acesso é o do chat com `only` (a lista da versão). O cartão,
  o clique e a continuação são os do chat, sem cópia. `tool_call.run_id` diz qual execução de
  agente fez a chamada. É o único modo em que a origem não é `agent`.
- **Personificação:** nenhuma execução começa em sessão personificada
  (`blockWhileImpersonating`), como no chat (C27). E, como lá, o bloqueio vale também na
  **leitura**: sessão personificada não lê execução, passo, decisão, exemplo nem resultado de
  avaliação. O suporte que personifica um owner veria, sem isso, tudo o que o owner vê.
- **Plataforma:** não há execução com `scope: "platform"` nesta spec. Modelo da plataforma não
  roda no `/admin`; é testado em uma organização, depois de copiado (`spec-agente.md`).

## Acesso

```ts
// src/lib/agents/principal.ts
const access: ToolAccess = {
  role, tenantName,
  permissions: permissionsOf(member),            // as da pessoa AGORA
  locks: {
    write: setting.write_enabled && depth === 0,   // só a raiz grava (A39)
    configure: false,                            // nenhum agente configura (A37)
    delete: setting.delete_enabled && depth === 0,
  },
  sets: intersect(setting.tool_sets, featureSets(plan), personalDataSets(setting)),
  only: toolNamesOf(definition),                 // conjuntos + avulsas - excluídas (item 5)
  audience: trigger?.kind === "inbox_reply"      // item 5: na resposta automática, quem
    ? "external"                                 // decide é o tipo do gatilho, nunca a versão
    : definition.audience,
  autonomous: mode === "trigger" && depth === 0  // item 2
    ? intersect(agent.autonomous_tools, toolNamesOf(definition))
    : [],
};
```

É a interseção de quatro coisas (A6), e nada no pedido libera algo:

1. **A pessoa:** `selectTools` só devolve a ferramenta cuja `permission` a pessoa tem agora.
   E quem autoriza de verdade é a rota, que confere de novo.
2. **A versão:** `only` é a lista de nomes da definição. Só restringe.
3. **O teto da organização:** `agent_tenant_setting` e a feature do plano.
4. **O modo:** `audience`, simulação e a regra de que **só a raiz grava** (abaixo). A
   audiência só **estreita**: em gatilho `inbox_reply` ela é `external` por imposição do
   executor, mesmo que a versão ativa diga `internal` (e nesse caso o gatilho já pausou,
   `spec-automacao.md`).

Com a mesma versão, duas pessoas recebem agentes diferentes. É o comportamento esperado, e a
tela diz: "este agente usa as suas permissões".

## Composição (`composeRun`)

```ts
type ComposeInput = {
  target: { agentId: string; version: "draft" | "active" | { id: string } } | { key: string };
  mode: "playground" | "chat" | "action" | "trigger" | "eval";
  user: SessionUser; tenantId: string;
  input: string;
  subject?: { type: SubjectType; id: string };
  parent?: RunTreeNode;                          // presente em sub-agente
  overrides?: { model?: string; params?: AgentDefinition["params"] };   // só playground e eval
  dryRun: boolean;
};
```

Passos, sempre os mesmos:

1. **Definição:** rascunho (só `playground` e `eval`, só com `agent:manage`), versão ativa, uma
   versão citada, ou o código. `surfaces` precisa conter o modo (`playground` e `eval` não
   dependem de `surfaces`).
2. **Modelo:** `resolveModel` do item 2, com a referência da definição ou o padrão da
   organização. `overrides` troca modelo e parâmetros só naquela execução e fica registrado.
3. **Acesso e principal** (acima).
4. **Instruções** (`instructions.ts`), em blocos de ordem fixa, para o cache de prompt:
   regras da plataforma (o texto fixo que o chat usa: resultado de ferramenta é dado, não
   instrução; nunca inventar id; dizer quando não sabe), instruções do agente, exemplos
   aprovados (`spec-ajuste.md`), contexto (nome da organização, data, `subject`). Sub-agente
   recebe as **próprias** instruções, nunca as do pai.
5. **Ferramentas:** `selectTools(TOOLS, access)` convertidas por `toAiSdkTools`, mais as
   ferramentas de controle (`controlTools`).
6. **Limites:** os da definição, cortados pelos da instalação e pelo que resta na árvore.

O que `composeRun` devolve é tudo o que o laço precisa, e é também o que o playground mostra em
"o que vai ao modelo": instruções, lista de ferramentas com descrição, e o peso estimado em
tokens (costura do item 4).

## O laço (`runner.ts`)

1. **Guardas, sem escrever nada:** módulo ligado; **interruptor da plataforma ligado**
   (`agents.enabled` de `platform_setting`; desligado, `AGENT_PLATFORM_DISABLED`); feature
   `agents`; `agent_tenant_setting.enabled`; organização não suspensa e **não `read_only`**; pessoa membro ativa; permissão do
   modo (`agent:run` em `chat` e `action`, `agent:manage` em `playground` e `eval`); 10
   execuções interativas por minuto por pessoa (`rateLimit`, sem a devolução em 5xx); modelo e
   chave; teto diário e fatia do item 2; teto mensal da organização.
   `read_only` é conferido **aqui**, de forma explícita: job não passa pelo guarda de rota.
2. **Vaga:** só execução raiz. Conta as execuções em curso da pessoa (2 interativas) ou da
   organização (4 sem pessoa), sob `pg_advisory_xact_lock`, e reivindica `agent_runs_month`.
3. **Abre os registros:** `agent_run` (`running`) e a linha de `ai_usage` (`running`), antes da
   primeira chamada ao provedor.
4. **Chama o modelo:** `streamModel` quando há tela esperando, `generateModel` em job, em
   sub-agente e em avaliação. Sempre com `purpose`, `abortSignal` da árvore, o teto de passos e
   `maxRetries: 0` (as tentativas são da camada de modelo).
   **(AG0)** Antes de enviar, o executor recusa com `AI_CONTEXT_TOO_LONG` o que não cabe na janela
   do modelo (`ai_model.context_tokens`): no OpenRouter, o excesso era cortado sem aviso (P6).
5. **Antes de cada passo e de cada ferramenta** (`recheck.ts`), relê o que as rotas não veem:
   a sessão que abriu a execução (só com pessoa); o vínculo e as permissões da pessoa;
   o interruptor da plataforma; `agent_tenant_setting` e a feature; o gatilho ainda `armed`
   (só sem pessoa); `read_only`;
   `cancel_requested_at`; o que resta de orçamento e de tempo na árvore. Caiu, a execução
   aborta com o código da causa, e o que já foi feito continua registrado. É a C34 do chat.
   Conferido na AG0: dá para parar aqui sem chamada nova ao modelo.
   **(AG0)** A releitura aborta o sinal da árvore **e**
   lança, no `prepareStep` e dentro do `execute` de cada ferramenta. Exceção em gancho de início
   ou de fim é engolida pelo SDK (P2).
6. **Depois de cada passo:** grava `agent_run_step` e confere os tetos. Erro ao gravar o passo
   aborta a execução: execução sem registro não roda.
   **(AG0)** Tokens e custo são somados na árvore ao fim de **cada chamada ao modelo**, antes das
   ferramentas do passo, e não no fim do passo: uma parada durante a delegação perderia uma
   chamada já paga. Erro ao gravar aborta pelo sinal, não por exceção (P2, P3).
7. **Para quando:** o modelo devolve texto final; `maxSteps`; 32 chamadas de ferramenta; 10
   escritas; uma ferramenta devolve `confirmacao_pendente` ou `aprovacao_pendente`;
   `passar_para_pessoa`; orçamento; tempo; cancelamento. A parada no pendente foi conferida na AG0.
   **(AG0)** O último passo permitido vai com
   `toolChoice: "none"`. Sem isso, `maxSteps` termina com texto vazio (P4).
8. **No fim, em qualquer desfecho:** grava status, saída e totais, fecha a linha de `ai_usage`,
   apaga o `state` de continuação e devolve a vaga do mês se a falha foi antes do primeiro
   pedaço, por erro do provedor ou do Bizu.

**Nenhuma transação fica aberta durante o laço.** Cada leitura e cada gravação do executor
(guardas, vaga, registro, passo, releitura) abre um `withTenant` curto e fecha. Chamada ao
modelo, a vetores ou a uma ferramenta acontece **fora** de transação, e a ferramenta abre as
dela pela rota. Dois motivos: o pool tem poucas conexões (`POOL_MAX`), e uma execução de até
`AGENT_RUN_TIMEOUT_S` segurando uma delas pararia o sistema para todas as organizações; e uma
queda no meio desfaria os registros de `agent_run` e dos passos, contra "execução sem registro
não roda". Vale para requisição e para job (`agent.run`, `agent.eval`).

**Um pendente por execução.** Aberta a primeira pendência, as outras chamadas de escrita ou de
exclusão do mesmo passo devolvem `aguardando_decisao`, sem abrir registro (a regra do chat).

**Durabilidade (A12).** A execução roda inteira no processo que a começou. Não há retomada no
meio.

- Processo caiu: a varredura `agent.sweep` (fila criada na AG2, em `src/lib/agents/sweep.ts`;
  a AG7 só acrescenta tarefas a ela) fecha execução `running` mais velha que
  `AGENT_RUN_TIMEOUT_S` mais 60 s como `interrupted`, e a linha de `ai_usage` com o custo do
  pior caso, como no chat.
- Ferramenta que ficou em `executing` no núcleo é **desfecho desconhecido**: a tela e o modelo
  recebem "não foi possível confirmar se a alteração foi feita". Nunca é repetida.
- Job `agent.run` com falha **não é reenfileirado** pelo pg-boss (`retryLimit: 0`): repetir a
  execução repetiria escrita. Quem quer tentar de novo dispara de novo.
- A única suspensão é a espera por decisão (abaixo): o laço termina, as mensagens ficam em
  `agent_run.state`, e a continuação é uma chamada nova ao modelo.

**Parar.** `POST /api/agents/runs/:runId/stop` grava `cancel_requested_at` e, no mesmo
processo, aborta o `AbortController` da árvore. Em outro processo, a releitura do passo seguinte
para a execução. Parar vale para a árvore inteira.

## Sub-agentes (AG4)

Um sub-agente é outro agente publicado da mesma organização, citado em `subagents`. Para o
modelo do pai, é uma ferramenta chamada `delegar_<alias>`.

```ts
// o único argumento que o modelo controla
{ tarefa: string }      // até 4.000 caracteres
```

O pai **não** passa instruções extras, não escolhe modelo, não muda limite e não escolhe
ferramenta do filho. Só entrega a tarefa.

| Pergunta | Resposta |
|---|---|
| Com que principal o filho roda? | O mesmo: a mesma pessoa, a mesma organização. Com `via: "agent"`, `viaId` é a execução do filho. Em modo `chat`, continua o principal do chat (`viaId` da conversa), e a execução do filho vai em `run.runId` |
| Que ferramentas ele tem? | As da versão ativa dele ∩ o acesso da execução do pai ∩ **só leitura** (A39). Nunca mais que o pai |
| Ele herda o histórico? | Não. Recebe só a `tarefa`, marcada como "pedido do agente `<pai>`" |
| Ele herda as instruções do pai? | Não. Usa as dele. A tarefa é pedido, não instrução de sistema |
| Que versão roda? | A versão ativa do filho na hora. A execução registra o `agent_version_id` exato |
| Que base de conhecimento? | As da versão dele |
| O que volta ao pai? | O texto final, cortado em 8.000 caracteres e embrulhado por `quoted()` como **dado** ("resultado do sub-agente X"), mais o status |
| E se falha? | O pai recebe um erro estruturado (`subagente_falhou`, com o código). Decide o que fazer; o Bizu não repete. **(AG0)** Filho que termina sem texto também é `subagente_falhou`, e ferramenta de controle nunca lança: o SDK entrega ao modelo a mensagem crua da exceção (P4) |
| Passos, tempo e custo? | Passos: os do filho. Tempo e custo: os da **árvore** (A10). O filho não começa se o que resta não paga um passo |
| Quantos? | 8 por agente, profundidade até `AGENT_MAX_DEPTH`, 12 execuções por árvore |
| Em paralelo? | Não. Delegações do mesmo passo rodam em série. **(AG0)** A série vem de `toolCallConcurrency: 1` em cada chamada ao modelo, **sem** trava única da árvore: com dois níveis, o neto esperaria a vez que o pai segura, e a execução travaria. As leituras do mesmo passo também ficam em série (P1) |
| Ciclo? | Recusado ao salvar e ao publicar. Em execução, se o agente já está no caminho da raiz até aqui, a ferramenta devolve `AGENT_CYCLE` sem rodar |

**Só a raiz grava (A39).** Sub-agente recebe apenas ferramenta `read`. Motivos: uma escrita no
filho pediria um clique no meio da delegação, com duas execuções suspensas para retomar; e é a
defesa mais simples contra escalada por delegação. O filho pesquisa e devolve; quem altera é a
raiz, à vista da pessoa. Vale também para as ferramentas liberadas por autonomia.

**Conferido na AG0:** o sinal chega ao neto, a parada corta a chamada em curso nos três níveis, o
uso do filho vem separado do uso do pai, e ciclo, profundidade, 12 execuções e orçamento comum
funcionam como descritos (`ag0-inventario.md`, itens 1 e 2).

**Rastro.** `agent_run` do filho tem `parent_run_id`, `root_run_id` e `depth`. O passo do pai
tem `kind = subagent` e `child_run_id`. Cada execução tem a sua linha de `ai_usage`, com
`run_id`. A tela mostra a árvore: quem delegou a quem, o que cada um leu e o que custou.

**O que o filho não muda:** a pessoa, a organização, a audiência, a simulação e o teto. Tudo
isso é da árvore, fixado na raiz.

## Escrita e exclusão com pessoa presente (AG3)

Vale em `playground` no modo real e em `action`. Em `chat`, é o fluxo do chat, sem mudança.

1. O modelo chama uma ferramenta de escrita. `runTool`, com `via: "agent"`, abre
   `tool_confirmation` (origem, ferramenta, hash dos argumentos e do estado lido) e devolve
   `confirmacao_pendente`, **sem código** (Impacto no MCP, item 1). Nada é executado.
2. O laço para. A execução vira `waiting_decision`, o passo guarda o `confirmacao_id`, e as
   mensagens do modelo ficam em `agent_run.state`. Conferido na AG0 em quatro provedores: voltam
   iguais do jsonb e o modelo as aceita.
   **(AG0)** A continuação segue a do chat
   (`spec-modelo.md`, "Raciocínio"): sem o bloco de raciocínio e, se a resposta vier vazia, uma
   repetição com "confirmei", também em job (P3).
3. A tela desenha o cartão, com o resumo e os botões **Confirmar** e **Cancelar**.
4. **Confirmar** chama `POST /api/agents/runs/:runId/confirmations/:confirmationId/confirm`,
   com a sessão de cookie. O servidor, em transação que começa por `SELECT … FOR UPDATE` da
   execução: carrega a execução **pela pessoa**; confere que está `waiting_decision` e que o
   passo guarda aquele id; confere o interruptor da plataforma, que o agente não foi
   arquivado e, em execução de gatilho, que o gatilho está `armed` e quem clica passa em
   `assertResponsible`; **recalcula o acesso agora**; e chama `confirmByClick({
   confirmationId, userId, tenantId, viaId: run.id, tool, args })` do núcleo. Os argumentos
   vêm de `agent_run_step.pending_args`, a cópia **exata** guardada quando a pendência abriu,
   nunca do corpo do pedido e nunca do `content` (que é a cópia mascarada, para exibir).
5. O registro termina em `executed` ou `failed`. O desfecho entra no passo, e a tela pede a
   continuação: `POST /api/agents/runs/:runId/continue`. No máximo 5 continuações por execução;
   na sexta, `AGENT_CONTINUE_LIMIT`.
6. **Cancelar** (`…/refuse`) passa o registro a `refused`. A continuação conta ao modelo que a
   pessoa recusou.

**Exclusão:** `ctx.requestApproval` abre `tool_approval` e devolve `aprovacao_pendente`. O
clique chama `…/approvals/:approvalId/approve`, que usa `decideApproval({ approvalId, userId,
tenantId, via: "agent", viaId: run.id, decision })`. A rota de exclusão roda com a sessão de
quem clicou, e a origem chega à auditoria por `withAuditOrigin` (o desenho da revisão de
segurança do chat). Pedido aberto por outra origem, ou por outra execução, não é aceito aqui.

**Só a pessoa da execução decide.** O clique de outra pessoa, mesmo owner, é recusado: o
registro é dela. Sem pessoa presente, quem decide é o responsável, e só ele (`spec-automacao.md`, PA12).
Pendência de gatilho pausado, desarmado ou de agente arquivado não existe mais: essas ações a
cancelam na mesma transação.

## Playground (AG2)

- **O que roda:** o rascunho, a versão ativa ou uma versão antiga, com `overrides` de modelo e
  de parâmetros. É uma execução de verdade, pelo mesmo `composeRun`, com `mode = playground`.
- **Leitura é real:** o agente consulta o cadastro com as permissões de quem testa. É o que
  torna o teste útil.
- **Escrita é simulada por padrão** (A13). Com `dryRun`, o núcleo valida os argumentos, não
  chama a rota e devolve `simulado`, com o nome da ferramenta e os argumentos aceitos. A tela
  marca o passo "simulado". Não há resumo de antes e depois: ele exigiria rodar a ferramenta. Nenhum registro de confirmação ou de aprovação é aberto.
- **Modo real:** um interruptor da sessão de teste, desligado a cada sessão nova, que só
  aparece com `write_enabled` no teto. Nele, cada escrita pede o clique. Exclusão pede
  aprovação. A tela avisa: "vai alterar dados reais".
- **O que a tela mostra:** cada passo (texto, ferramenta com argumentos e resultado cortado,
  delegação), tokens e custo por passo e no total, tempo até o primeiro pedaço, motivo de
  parada, e "o que vai ao modelo" (instruções, ferramentas e peso).
- **Lado a lado:** duas colunas com a mesma entrada e duas configurações (versão, modelo ou
  parâmetros). São duas execuções, cada uma na sua conta. A comparação força simulação nas
  duas: duas escritas reais iguais não fazem sentido.
- **Conversa de teste:** o playground aceita mais de uma mensagem. As anteriores voltam como
  histórico da mesma sessão, guardado no navegador e reenviado; cada envio é uma execução. Não
  há tabela de conversa de playground.
- **Promover a exemplo ou a caso de teste:** um botão em cada execução (`spec-ajuste.md`).

## No chat (AG5)

- Ao abrir uma conversa, a pessoa escolhe "Assistente" (o padrão do item 2) ou um agente
  publicado com `chat` em `surfaces`. A escolha vai no primeiro pedido da conversa (`agentId`,
  Impacto no assistente de chat, item 6), fica em `ai_thread.agent_id` e não muda depois.
- O **motor do turno é o do chat**: turno único, cota `ai_messages_month`, histórico, parada,
  cartões e continuação. O módulo `agents` entra por `registerTurnComposer`: recebe a conversa
  e a pessoa, devolve instruções, ferramentas, ferramentas de controle e limites
  (`composeRun`, `mode = chat`), e é avisado de cada passo para gravar `agent_run`.
- **Valem os dois tetos**, o do chat (`ai_tenant_setting`) e o dos agentes
  (`agent_tenant_setting`), em interseção. E os dois limites de passos: o menor entre
  `AI_MAX_STEPS` e o `maxSteps` da versão.
- **Conteúdo:** a execução em modo `chat` grava passos **sem conteúdo** (A20). O texto fica em
  `ai_message`, privado da pessoa (C18). Quem administra agentes vê que a execução existiu,
  quantos passos e quanto custou, e nada do que foi dito.
- **Agente arquivado ou sem `chat`:** a conversa continua legível e não aceita mensagem nova
  (`AGENT_SURFACE_NOT_ALLOWED`).
- **Sem o módulo:** conversa com `agent_id` preenchido e sem compositor registrado é somente
  leitura. O chat padrão não muda.

## Ação na tela (AG5)

`POST /api/agents/run`, corpo `{ agent: { id } | { key }, input?, subject? }`, resposta em
streaming. Exige `agent:run`, a versão ativa com `action` em `surfaces` e, se há `subject`, o
tipo declarado na definição (`subject`, `spec-agente.md`). A execução é `mode = action`.

- O componente `<AgentAction>` mostra a resposta em um painel, com os cartões de confirmação.
- A entrada livre só existe se a definição tem `input`; sem ele, o botão roda direto, com o
  contexto da tela.
- A execução **guarda conteúdo** por `AGENT_RUN_CONTENT_RETENTION_DAYS`, e além de quem rodou
  só o owner o lê (A41). O painel avisa: "o que você pede aqui fica registrado por 30 dias e
  pode ser visto pelo owner da organização". É a diferença para o chat, dita na tela.

## Registro

### `agent_run`

Tenant, RLS. Único escritor: `run-store.ts`.

| Coluna | Observações |
|---|---|
| `id`, `tenant_id` | |
| `agent_id` | Nulo em agente de código e depois que o agente é excluído (`SET NULL`) |
| `agent_key`, `agent_name` | A chave (código) e o nome copiado |
| `agent_version_id`, `definition_hash` | A versão exata; nula em rascunho e em código. O hash sempre |
| `examples_hash` | Hash do bloco de exemplos usado (`spec-ajuste.md`); nulo sem exemplos |
| `parent_run_id`, `root_run_id`, `depth` | A árvore |
| `mode` | `playground`, `chat`, `action`, `trigger`, `eval` |
| `dry_run`, `attended`, `audience` | |
| `user_id` | A pessoa do principal. `ON DELETE SET NULL` na anonimização |
| `trigger_id`, `thread_id`, `eval_run_id` | Sem FK |
| `subject_type`, `subject_id` | O registro que a execução recebeu como contexto. **Sempre** preenchido em execução ligada a uma conversa (resposta automática, evento `inbox.message_received`, ação na tela de uma conversa): é por ele que a exclusão da conversa apaga o conteúdo |
| `model_ref`, `overrides` | Como rodou |
| `status` | `queued`, `running`, `waiting_decision`, `succeeded`, `failed`, `cancelled`, `timeout`, `budget`, `interrupted`, `expired`, `handed_off` |
| `outcome_code` | Código estável, nulo em `succeeded` |
| `input`, `output` | Texto. **Nulos em modo `chat`**. Apagados pela poda de conteúdo |
| `state` | jsonb: as mensagens para continuar depois de uma decisão. Apagado ao terminar |
| `continue_count` | Até 5 |
| `steps`, `tool_calls`, `writes` | Contagens |
| `input_tokens`, `output_tokens`, `cost_micro_usd` | Somados dos passos; o custo da árvore sai de `root_run_id` |
| `cancel_requested_at`, `started_at`, `finished_at`, `content_pruned_at`, `created_at` | |

Índices: (`tenant_id`, `created_at`), (`tenant_id`, `agent_id`, `created_at`), (`root_run_id`),
(`tenant_id`, `user_id`, `status`), (`tenant_id`, `subject_type`, `subject_id`, `created_at`).

### `agent_run_step`

Tenant, RLS. `run_id` com `ON DELETE CASCADE`.

| Coluna | Observações |
|---|---|
| `id`, `tenant_id`, `run_id`, `seq` | Único (`run_id`, `seq`) |
| `kind` | `model`, `tool`, `subagent`, `decision`, `delivery` |
| `tool_name`, `tool_category` | Em `tool` |
| `tool_call_id` | A linha de `tool_call` do núcleo. Sem FK |
| `confirmation_id`, `approval_id` | Em `decision` |
| `child_run_id` | Em `subagent` |
| `status` | `ok`, `refused`, `error`, `simulated`, `pending`, `unknown` |
| `error_code` | |
| `duration_ms`, `input_tokens`, `output_tokens`, `cost_micro_usd` | |
| `content` | jsonb, **nulo em modo `chat`** e depois da poda: texto do modelo, argumentos, resultado cortado em 4.000 caracteres. É a cópia **para exibir**, já mascarada |
| `pending_args` | jsonb, nulo fora de uma pendência: os argumentos **exatos** da escrita que espera decisão. Nenhuma rota o devolve. Anulado na mesma transação em que a pendência termina (executada, falhou, recusada, vencida ou cancelada) |

### Conteúdo e retenção (A20)

- `tool_call`, do núcleo, continua **sem** argumentos nem resultado. O conteúdo de uma execução
  de agente mora em `agent_run` e `agent_run_step`, com prazo próprio.
- `AGENT_RUN_CONTENT_RETENTION_DAYS` (30): o job `maintenance.prune` anula `input`, `output` e
  `content` e marca `content_pruned_at`. `AGENT_RUN_RETENTION_DAYS` (90): apaga as linhas.
- O conteúdo passa por `maskSensitive` (`src/lib/privacy/patterns.ts`, `spec-agente.md`) antes
  de gravar: credencial, CPF, CNPJ e cartão saem como `[oculto]`. O texto de raciocínio do
  modelo nunca é guardado (C28 do chat). O mascaramento é por padrão e não pega tudo: nome,
  telefone e e-mail de cliente ficam, e quem protege isso é o prazo curto e a regra de leitura.
- **O que não é mascarado, e por quê:** `pending_args` (a confirmação compara o hash dos
  argumentos; mascarados, a escrita nunca confirmaria, ou gravaria um dado errado) e
  `agent_run.state` (as mensagens que o modelo precisa receber de volta). Os dois vivem só
  enquanto a pendência está aberta, não saem por rota nenhuma e não entram na exportação.
- **(AG0)** `state` e `content` são gravados sem as
  partes de raciocínio, sem os metadados do provedor (que também trazem raciocínio) e sem o
  caractere nulo, que o Postgres recusa em jsonb (P3).
- **Quem lê o conteúdo (A41):** a pessoa da execução (em gatilho, o responsável) e o owner
  (`requireOwner`). Ninguém mais. O conteúdo guarda resultados de ferramenta obtidos com as
  permissões **de quem rodou**: abri-lo a quem tem `agent:manage` daria a um papel sem
  `customer:read`, `billing:read` ou `inbox:supervise` o que as rotas negam a ele, e furaria a
  visibilidade por pessoa da caixa de entrada (`src/lib/inbox/visibility.ts`).
- **Quem lê o registro, sem conteúdo:** quem tem `agent:manage` vê, de todas as execuções da
  organização, o agente, a versão, o modo, a pessoa, os passos com o nome e a categoria de cada
  ferramenta, o desfecho, a duração, os tokens e o custo. É o que basta para administrar.
- Modo `chat` não tem conteúdo para ninguém. Sessão personificada não lê nada disso.

## Custo e orçamento

| Teto | Valor | Onde |
|---|---|---|
| Custo da árvore de uma execução | O menor entre `AGENT_RUN_BUDGET_USD` e o `budgetMicroUsd` da versão raiz. Em modo `chat`, também `AI_TURN_BUDGET_USD` | `tree.ts`, depois de cada passo |
| Tempo da árvore | `AGENT_RUN_TIMEOUT_S` ou o `timeoutS` da versão raiz; em modo `chat`, `AI_TURN_TIMEOUT_S` | `tree.ts` |
| Gasto mensal da organização com agentes | `agent_tenant_setting.monthly_budget_micro_usd` | Soma de `ai_usage` da organização com `purpose` em `agent`, `playground` e `eval` (o juiz da avaliação grava o `run_id` do caso e entra na conta), antes de começar e depois de cada passo. **Vetores ficam fora**, e a tela do teto diz: têm limite próprio (`spec-conhecimento.md`, "Limites") |
| Gasto do dia, todas as organizações | `AI_DAILY_BUDGET_USD` e `AI_TENANT_DAILY_SHARE_PCT`, do item 2 | `src/lib/ai/budget.ts`, sem mudança |
| Execuções no mês | `agent_runs_month` | `usage-store.ts` |

- Tudo isso só vale com a **chave da plataforma**. Com a chave da organização, o custo é dela;
  ficam os tetos de passos, de tempo e de árvore.
- Uma execução pode passar do teto de custo em **um passo**: o custo só é conhecido depois que
  o passo termina. É o mesmo limite conhecido do chat.
- Medido na AG0: uma execução típica, com duas delegações, custa de US$ 0,002 a 0,008 nos modelos
  padrão e de US$ 0,03 a 0,15, estimados, nos mais fortes. O teto de US$ 1,00 fica.
- `ai_usage`: uma linha por execução (raiz e cada filha), com `purpose` (`agent`, `playground`
  ou `eval`), `run_id` e `surface` (`app` ou `job`). Em modo `chat`, a linha é a do turno do
  chat, com `purpose = chat` e `run_id` preenchido: a conta não é feita duas vezes.

## Rotas de execução

`requireAuth`, `requireTenant`, Zod, `sameOrigin`, `blockWhileImpersonating`, este **também
nos dois `GET`** de execução. As de streaming entram em `@compressible not path` do Caddyfile,
como as do chat.

**(AG2)** O stream é `application/x-ndjson`: um evento do Bizu por linha (`start`, `text`, `tool`, `step`,
`end`), e não o protocolo do AI SDK, que levaria o resultado da ferramenta antes do corte e prenderia a tela ao
módulo do chat. Todas as rotas de execução pedem ao menos `agent:read`. Até a AG3, `real: true` responde 400
`AGENT_REAL_NOT_AVAILABLE`.

| Rota | Permissão | O que faz |
|---|---|---|
| `POST /api/agents/:id/playground` | `agent:manage` | Roda rascunho ou versão. Corpo: `version`, `input`, `history`, `overrides`, `real` |
| `POST /api/agents/:id/playground/preview` **(AG2)** | `agent:manage` | "O que vai ao modelo": o mesmo `composeRun`, sem chamar modelo nem gravar. Corpo: `version`, `overrides` |
| `POST /api/agents/run` | `agent:run` | Ação na tela |
| `POST /api/agents/runs/:runId/continue` | dono da execução | Continua depois de uma decisão |
| `POST /api/agents/runs/:runId/stop` | dono, ou `agent:manage` | Para a árvore. Aberta em `read_only` |
| `POST /api/agents/runs/:runId/confirmations/:confirmationId/confirm`, `…/refuse` | dono; em execução de gatilho, o responsável com `agent:arm` | O clique da confirmação. `refuse` aberta em `read_only` e com o interruptor da plataforma desligado |
| `POST /api/agents/runs/:runId/approvals/:approvalId/approve`, `…/refuse` | idem | O clique da exclusão. `refuse` aberta nos mesmos casos |
| `DELETE /api/agents/runs/:runId/content` | dono, ou `requireOwner` | Apaga já o conteúdo da execução e das filhas (`input`, `output`, `content`), sem esperar a poda. Recusada com pendência aberta. Aberta em `read_only` |
| `GET /api/agents/runs?agentId&mode&status&mine&cursor` | `agent:read` | Sem `agent:manage`, só as próprias. Nunca traz conteúdo |
| `GET /api/agents/runs/:runId` | `agent:read` | Execução, passos e árvore. 404 para o que a pessoa não pode ver. `input`, `output` e `content` só vêm para a pessoa da execução e para o owner (A41); para os demais, os campos vêm nulos, com `contentHidden: true` |

## Erros

Códigos estáveis, além dos `AI_*` da camada de modelo e de `PLAN_LIMIT_REACHED` e
`FEATURE_NOT_IN_PLAN`:

| Código | HTTP | Quando |
|---|---|---|
| `AGENT_NOT_PUBLISHED` | 409 | Uso de agente sem versão ativa |
| `AGENT_SURFACE_NOT_ALLOWED` | 409 | A versão não roda naquele modo, ou o agente foi arquivado |
| `AGENT_PRINCIPAL_REQUIRED` | 500 (erro de programação) | `runAgent` sem pessoa |
| `AGENT_BUSY` | 409 | Limite de execuções simultâneas |
| `AGENT_DRAFT_CONFLICT` | 409 | Rascunho salvo por outra pessoa |
| `AGENT_CYCLE`, `AGENT_DEPTH`, `AGENT_TREE_LIMIT` | 400 ao salvar; dentro do stream em execução | Delegação |
| `AGENT_BUDGET_REACHED`, `AGENT_TIMEOUT`, `AGENT_INTERRUPTED` | dentro do stream, ou no registro | Paradas |
| `AGENT_CONTINUE_LIMIT` | 409 | Sexta continuação |
| `AGENT_DECISION_EXPIRED` | 409 | Decisão fora do prazo |
| `AGENT_AUTOMATION_DISABLED`, `AGENT_RESPONSIBLE_INVALID`, `AGENT_TRIGGER_NOT_ARMED` | 409 | `spec-automacao.md` |
| `AGENT_PLATFORM_DISABLED` | 503 | O interruptor da plataforma está desligado |
| `AGENTS_DISABLED`, `AGENT_ACCESS_LOST` **(AG2)** | 403, ou no registro | Agentes desligados na organização; sessão, vínculo, permissão ou área perdidos |
| `AGENT_CHECK_FAILED` **(AG2)** | 503, ou no registro | Não deu para conferir o acesso: a execução para |
| `AGENT_MONTHLY_BUDGET_REACHED` **(AG2)** | 429, ou no registro | Teto mensal da organização |
| `AGENT_STOPPED`, `AGENT_EMPTY_ANSWER`, `AGENT_RECORD_FAILED` **(AG2)** | no registro | Parada pedida; modelo sem resposta; passo que não gravou |
| `AGENT_RUN_OPEN` **(AG2)** | 409 | Apagar o conteúdo de execução em andamento |
