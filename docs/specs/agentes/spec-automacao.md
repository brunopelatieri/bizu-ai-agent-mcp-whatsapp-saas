# SPEC, parte 3: agente sem pessoa (gatilhos, decisões, autonomia e resposta automática)

- **Índice:** `spec.md`. **Fases:** AG7 (gatilhos, responsável, fila de decisões, autonomia) e
  AG8 (resposta automática no WhatsApp).
- **Pasta:** `src/lib/agents/automation/` e `src/lib/agents/reply/`.
- É a parte mais sensível da spec. Toda fase daqui tem `/security-review`.

## Arquivos

| Arquivo | Responsabilidade |
|---|---|
| `automation/trigger-store.ts` | **Único** leitor e escritor de `agent_trigger` |
| `automation/arm.ts` | Armar, pausar e desarmar; os retratos do alcance, da definição, dos exemplos e da autonomia (A40) |
| `automation/responsible.ts` | `assertResponsible`: as barreiras de conta do responsável, antes de cada execução |
| `automation/schedule.ts` | Próximo horário de um gatilho de agenda |
| `automation/events.ts` | `defineAgentEvent`, `emitAgentEvent` e a lista de eventos |
| `automation/job.ts` | Tratadores das filas `agent.run` e `agent.schedule`, e as tarefas de automação da varredura `agent.sweep` (a fila nasce na AG2, `spec-execucao.md`) |
| `automation/decision-queue.ts` | As pendências do responsável |
| `reply/guard.ts` | As travas antes de gerar uma resposta |
| `reply/delivery.ts` | As travas depois de gerar, e a entrega |
| `reply/outbound-text.ts` | O que conta como endereço e como contato no texto que sai (A42) |
| `reply/state-store.ts` | **Único** leitor e escritor de `agent_conversation_state` e `agent_reply_channel` |

## A regra

Sem ninguém na tela, **três coisas** substituem a pessoa:

1. **Um responsável nomeado** (PA4): a execução roda com o principal dele. O que ele não pode,
   o agente não pode.
2. **Uma fila de decisões** (PA5): toda escrita espera o clique dele, salvo a ferramenta que o
   owner liberou. Exclusão sempre espera.
3. **Falha fechada:** qualquer conferência que não passa pausa o gatilho. Nunca "roda assim
   mesmo com menos".

## `agent_trigger`

Tenant, RLS.

| Coluna | Observações |
|---|---|
| `id`, `tenant_id`, `agent_id` (`CASCADE`, nulo), `agent_key` (nulo) | `CHECK`: exatamente um dos dois. `agent_key` é a chave de um agente em código (`spec-agente.md`) |
| `kind` | `schedule`, `event`, `inbox_reply` |
| `event_key` | Só em `event`; uma chave de `defineAgentEvent` |
| `config` | jsonb: a agenda, ou os números e o horário da resposta automática |
| `prompt` | Texto fixo que vira a entrada da execução, até 2.000 caracteres. Vazio em `inbox_reply` |
| `responsible_user_id` | Quem armou. `ON DELETE SET NULL`, e nulo pausa |
| `status` | `armed`, `paused`, `disarmed` |
| `paused_reason` | `responsible_left`, `permission_lost`, `account_blocked`, `reach_widened`, `definition_changed`, `autonomy_widened`, `audience`, `agent_archived`, `ceiling`, `plan`, `failures`, `manual` |
| `armed_reach` | text[]: o alcance efetivo que o responsável viu ao armar |
| `armed_definition_hash` | O retrato do **que o agente foi mandado fazer**: hash do `definition_hash` da raiz com os das versões ativas de toda a árvore de sub-agentes, em ordem (A40) |
| `armed_examples_hash` | Hash do bloco de exemplos aprovados da raiz e dos sub-agentes ao armar; nulo sem exemplos (A40) |
| `armed_autonomous` | text[]: o que rodava sozinho quando o responsável armou (A40) |
| `armed_version` | O número da versão ativa ao armar (informativo) |
| `max_runs_per_hour` | Padrão 30, máximo 120. Vale em `schedule` e `event`; em `inbox_reply` os tetos são por conversa e por organização (abaixo) |
| `next_run_at`, `last_run_at`, `last_status`, `consecutive_failures` | |
| `armed_by`, `armed_at`, `created_at`, `updated_at` | |

## Armar

`POST /api/agents/triggers/:triggerId/arm`, com `agent:arm` e `confirmIdentity`.

- **Quem arma é o responsável.** Ninguém nomeia outra pessoa: assumir responsabilidade é ato
  próprio, com senha.
- A tela mostra antes: o **alcance efetivo** (o que o agente pode ler, criar, editar e pedir
  para excluir), o que roda sozinho (`autonomous_tools`), e o texto "o agente vai agir com as
  suas permissões; o que ele fizer aparece na auditoria em seu nome".
- Condições: agente publicado com `trigger` em `surfaces`; feature `agent_automation`;
  `automation_enabled` no teto; limite `agent_triggers`; `JOBS_MODE` diferente de `off` (senão
  `AGENT_AUTOMATION_DISABLED`, com a explicação).
- Grava `armed_reach`, `armed_definition_hash`, `armed_examples_hash`, `armed_autonomous`,
  `armed_version`, `responsible_user_id` e a auditoria `agent.trigger_armed`.

**O gatilho roda a versão ativa, não a que estava ativa ao armar (A16).** Antes de cada
execução, o alcance efetivo atual é comparado com `armed_reach`. Se o atual **não cabe** no
retrato (alguma ferramenta nova, na raiz ou em um sub-agente), o gatilho pausa com
`reach_widened`, seja quem for que publicou. A publicação faz a mesma conta na hora e devolve
a lista dos gatilhos que pausaram.

**O responsável responde pelo que viu, não só pelas ferramentas (A40).** O alcance diz *com o
quê* o agente trabalha; as instruções, os exemplos, o modelo, as bases, os campos de `reply` e
a versão dos sub-agentes dizem *o que ele faz*. Por isso o gatilho guarda três retratos além do
alcance, e os confere em dois momentos:

| O que mudou | Quem mudou | O que acontece |
|---|---|---|
| A definição da raiz ou a versão ativa de um sub-agente (publicação) | O próprio responsável | O retrato é atualizado na mesma transação da publicação, se o alcance não cresceu. A auditoria da publicação registra os gatilhos atualizados |
| Idem | Outra pessoa | O gatilho pausa com `definition_changed` |
| Os exemplos aprovados (aprovar, arquivar, editar, reordenar) | O próprio responsável | Retrato atualizado na mesma transação |
| Idem | Outra pessoa | Pausa com `definition_changed` |
| A lista de autonomia **cresceu** (`spec-agente.md`) | O owner que é o responsável | Retrato atualizado (ele usou a senha) |
| Idem | O owner, em gatilho de outra pessoa | Pausa com `autonomy_widened` |
| A lista de autonomia diminuiu | Qualquer um | Nada: tirar nunca é risco |
| O código de um agente definido em código (deploy) | Ninguém da organização | Pausa com `definition_changed` na primeira conferência |

- **No ato:** publicar, mexer em exemplo aprovado e mudar a autonomia fazem a conta na mesma
  transação, para todo gatilho armado cuja árvore contém aquele agente, e devolvem a lista dos
  que pausaram. `GET /api/agents/:id/publish/preview` mostra antes quais pausariam e por quê.
- **Antes de cada execução:** os três retratos são comparados de novo com o estado atual. Diferença
  que não passou pelo ato (deploy, caminho esquecido, dado alterado por fora) pausa. É a
  conferência que vale; a do ato existe para avisar na hora.
- **O que o retrato não cobre**, e fica dito: o conteúdo das bases de conhecimento (é dado, e
  volta marcado como dado), o modelo padrão da organização quando a definição usa `model:
  null`, e o modelo escolhido pela plataforma para um agente em código. Os dois últimos são atos
  do owner e do `platform_owner`, com auditoria.

### Quando o gatilho pausa

| Motivo | Detectado em |
|---|---|
| O responsável saiu da equipe, foi banido ou tem exclusão agendada | Conferência antes de cada execução, e na remoção do membro |
| O responsável perdeu `agent:arm` (ou, em `inbox_reply`, deixou de ser owner ou perdeu `inbox:reply`) | Conferência antes de cada execução |
| O responsável caiu em um bloqueio de conta: e-mail por verificar, telefone por confirmar, 2FA exigido pela organização e não ligado | Conferência antes de cada execução (`account_blocked`) |
| O alcance cresceu | Publicação e antes de cada execução |
| A definição, os exemplos ou a versão de um sub-agente mudaram por ato de outra pessoa (A40) | No ato e antes de cada execução |
| O que roda sozinho cresceu (A40) | Mudança da autonomia e antes de cada execução |
| Em `inbox_reply`, a versão ativa não é `external` ou não tem `reply` | Publicação e antes de cada execução (`audience`) |
| O agente foi arquivado | Arquivamento |
| O teto baixou (`automation_enabled`, `auto_reply_enabled`, `enabled`) | Mudança do teto e antes de cada execução |
| O plano perdeu a feature | Antes de cada execução |
| 5 execuções seguidas falharam (`failures`). Em `inbox_reply` só conta falha de configuração, não a recusa de uma mensagem ("O que conta como falha do gatilho") | Depois de cada execução |
| Alguém pausou | `POST …/pause` |

Pausar grava `agent.trigger_paused` com o motivo, e a tela de agentes mostra o aviso ao owner e
ao responsável. Voltar a rodar é sempre armar de novo, com senha, vendo de novo o alcance, o
que mudou na definição e o que roda sozinho.

**Pausar, desarmar e arquivar fecham o que estava aberto.** Na mesma transação, as
confirmações e aprovações pendentes das execuções daquele gatilho são canceladas no núcleo
(a mesma operação que o chat usa ao começar um turno novo), e as execuções em
`waiting_decision` terminam `cancelled`, com `outcome_code = trigger_not_armed`. Uma escrita
pedida antes da pausa não pode ser confirmada depois dela.

**Somente leitura (`read_only`)** não pausa: a execução simplesmente não roda enquanto durar,
e o gatilho volta sozinho quando a organização regulariza. As pendências abertas continuam
com o prazo delas, e o clique é recusado enquanto durar.

**Interruptor da plataforma** (`/admin/agentes`, chave `agents.enabled` de `platform_setting`):
é o freio de emergência, e age como o `read_only`, para todas as organizações. Desligado,
nenhuma execução começa (com ou sem pessoa), `agent.schedule` não enfileira, a releitura de
cada passo aborta o que está em curso, nenhuma resposta automática é gerada nem enviada, e o
clique de uma decisão é recusado (`AGENT_PLATFORM_DISABLED`). Nenhum modelo é chamado.
Cadastro, leitura, pausar, desarmar e desligar continuam funcionando. Não pausa gatilho:
religado, os gatilhos armados voltam a rodar, e horário perdido roda uma vez. O valor é lido
a cada conferência, com cache em processo de no máximo 30 segundos.

## O responsável (`responsible.ts`)

Antes de **cada** execução, uma função única, `assertResponsible`, aplica à pessoa as mesmas
barreiras que `requireAuth` e `requireTenant` aplicam a uma sessão. Ela **chama as funções que
os guardas chamam**, não uma cópia das regras:

- é membro ativo da organização, não está banida nem com exclusão agendada;
- e-mail verificado, quando a instalação exige (`EMAIL_NOT_VERIFIED`);
- telefone confirmado, quando a instalação exige (`teamPhoneGatePasses`, de `src/lib/phone/gate.ts`);
- 2FA ligado, quando a organização exige (`TENANT_2FA_REQUIRED`);
- tem `agent:arm`;
- em `inbox_reply`: **é owner** e tem `inbox:reply`.

Passou, o executor monta o principal com o `userId` dela. Não passou, o gatilho pausa (falha
fechada). Se um guarda novo entrar em `requireAuth` ou `requireTenant`, entra aqui pela mesma
função; o teste `tests/db/agent-responsible.test.ts` percorre a lista de códigos dos dois
guardas e falha se um deles não pausar o gatilho.

Nas ferramentas há uma segunda barreira: cada uma chama uma rota, e a rota relê `member` e
`user` e aplica os guardas de novo (papel, permissão, `read_only`, bloqueio de telefone). **Na
resposta automática não há essa segunda barreira**, porque o envio é do executor e não passa
por rota: por isso `assertResponsible` roda duas vezes nela, antes de gerar e antes de enviar.
Ferramenta cuja rota pede senha (`confirmIdentity`) ou 2FA nunca funciona para agente: o
principal não tem como responder, e o núcleo já a recusa.

O que o responsável vê: a lista "Em meu nome" (`/app/agentes/em-meu-nome`), com os gatilhos
que armou, as execuções deles e as decisões pendentes.

## Fila de decisões (PA5)

1. A execução sem pessoa chama uma ferramenta `write` que **não** está em `access.autonomous`.
   O núcleo abre `tool_confirmation`, com o prazo de `AGENT_DECISION_TTL_HOURS` (Impacto no
   MCP, item 3), e devolve `confirmacao_pendente`.
2. O laço para. A execução fica `waiting_decision`, com as mensagens em `state`.
3. A pendência aparece em `GET /api/agents/decisions` para o responsável, com o resumo (antes e
   depois, quando é edição), o agente, o gatilho e o que disparou. O menu "Agentes" mostra o
   contador.
4. O responsável clica em **Confirmar** ou **Recusar**, nas mesmas rotas da execução com
   pessoa (`spec-execucao.md`). Antes de qualquer coisa, o servidor confere que o gatilho da
   execução está `armed`, que o agente não foi arquivado, que o interruptor da plataforma está
   ligado e que quem clica é o responsável e passa em `assertResponsible`. Depois recalcula o
   acesso, chama `confirmByClick` e, em vez de devolver um stream, enfileira a continuação
   (`agent.run`, com `continue: runId`). **Recusar** não depende dessas conferências: negar é
   sempre possível.
5. Vencido o prazo, `agent.sweep` fecha a execução como `expired`. Nada é feito.

Regras:

- **Estado que mudou invalida.** A ferramenta relê o alvo no clique; se o registro mudou desde
  o pedido, devolve `confirmacao_invalida`, como em toda confirmação do núcleo. Com 24 horas de
  prazo, isso acontece mais; é o comportamento certo.
- **Só o responsável decide** (PA12). Não há fila da equipe: a escrita sai com as permissões
  dele, e outra pessoa decidindo agiria com as permissões de outro. Se ele não pode decidir, a
  pendência vence, e outra pessoa com `agent:arm` arma o gatilho em nome próprio.
- **Limite do módulo:** cada execução para na primeira pendência, e um gatilho tem no máximo
  5 execuções em `waiting_decision`. Com 5, o gatilho não começa execução nova (o disparo é
  registrado como pulado, motivo `decision_queue_full`) até o responsável decidir ou o prazo
  vencer. Um gatilho que dispara muito não enche a fila sem fim. Pedidos de exclusão têm, além
  disso, o limite do núcleo (5 pendentes por `budgetKey`).
- **Exclusão** entra na mesma fila, por `tool_approval` e `decideApproval`, e nunca tem
  liberação.
- **Aviso:** só na tela, nesta versão. E-mail de "há decisões pendentes" fica para depois.

## Autonomia (PA5, A15)

`PUT /api/agents/:id/autonomy`, `requireOwner` e `confirmIdentity`.

- É uma lista de **nomes de ferramenta `write`** que estão no alcance da versão ativa.
  `configure` e `delete` são recusados na gravação e ignorados pelo núcleo.
- Vale só em execução **sem pessoa**, na **raiz**, de gatilho **armado**. Com pessoa presente,
  toda escrita pede clique, com ou sem liberação. Sub-agente não grava (A39).
- É do agente, não da versão: versão nova que deixa de usar uma ferramenta liberada
  simplesmente não a usa; versão nova que passa a usar uma ferramenta não liberada manda para
  a fila (e, se a ferramenta é nova no alcance, pausa o gatilho, A16).
- **Liberar não vale por cima de quem já armou (A40).** O responsável aceitou o risco vendo o
  que rodava sozinho naquele dia (`armed_autonomous`). Se o owner libera mais uma ferramenta e
  o gatilho é de outra pessoa, o gatilho pausa com `autonomy_widened`, e ela arma de novo,
  vendo a lista nova. Se o owner é o próprio responsável, o retrato é atualizado: ele acabou
  de confirmar com a senha. Antes de cada execução, a lista efetiva (`autonomous_tools` ∩
  ferramentas da versão) precisa caber em `armed_autonomous`; o que sobra não roda sozinho
  nem com o retrato errado: pausa.
- A tela lista cada ferramenta com o que ela faz e o aviso: "texto de terceiros lido pelo
  agente pode levá-lo a usar esta ferramenta".
- Ferramenta com `third_party_content` no resultado e agente com ferramenta liberada na mesma
  versão: a tela marca o par com destaque. É o caminho da injeção, e o owner decide vendo.

## Gatilho de agenda

`config`: `{ every: "day" | "week" | "hours", time?: "HH:MM", weekdays?: number[],
intervalHours?: number, timezone: string }`. Intervalo mínimo de 1 hora.

- O agendamento `agent.schedule` roda a cada minuto (cron do pg-boss, UTC). Em
  `withPlatformScope("agenda de agentes")`, faz um `UPDATE … SET next_run_at = <próximo> WHERE
  status = 'armed' AND kind = 'schedule' AND next_run_at <= now() RETURNING`, e enfileira um
  `agent.run` por linha, com `tenantId` e `triggerId`. A reivindicação é atômica: dois
  processos não disparam o mesmo horário.
- Horário perdido (worker fora do ar) roda **uma vez** ao voltar, não uma por horário perdido.
- A entrada da execução é o `prompt` do gatilho.

## Gatilho de evento

Não existe barramento de eventos no projeto (A17). Um evento de agente é declarado em código:

```ts
// src/lib/agents/automation/events.ts
export const customerCreated = defineAgentEvent({
  key: "customer.created",
  label: "Cliente criado",
  subject: "customer",
});

// no ponto do produto, com o AfterCommit que o tratador já recebe
emitAgentEvent(after, "customer.created", { tenantId, subjectId: customer.id });
```

- `emitAgentEvent` roda **depois do commit** e só enfileira. A carga do job tem ids, nunca
  conteúdo: `{ tenantId, triggerId, subjectType, subjectId }`. O agente lê o registro pelas
  ferramentas, com a permissão do responsável.
- **Ação de agente não dispara agente.** `emitAgentEvent` não enfileira nada quando há um
  principal de agente no contexto (`currentPrincipal()?.via === "agent"`). Sem isso, um agente
  que cria cliente dispararia o agente de "cliente criado", que dispara outro.
- `singletonKey` por gatilho e registro: o mesmo evento do mesmo registro não entra duas vezes
  enquanto o primeiro está na fila. `max_runs_per_hour` corta o excesso; o que passa do teto é
  descartado e contado, não acumulado.
- Eventos da primeira versão: `customer.created` e `inbox.message_received` (audiência
  interna: classificar, etiquetar, resumir). O projeto derivado acrescenta os dele com uma
  declaração e uma chamada.
- Módulo apagado: `emitAgentEvent` é chamado por um registro (`registerAgentEventSink`), e sem
  registro não faz nada. O ponto do produto não importa o módulo.

## Jobs

Filas novas em `src/jobs/queues.ts`, cada uma com fila de mortos, e os tratadores em
`registerWorkers`.

| Fila | Carga | Observações |
|---|---|---|
| `agent.run` | `{ tenantId, triggerId, subjectType?, subjectId?, continue? }` | `retryLimit: 0` (A12). `singletonKey` conforme o gatilho. **Não roda dentro de uma transação:** cada leitura e cada gravação do executor abre um `withTenant` curto e fecha (`spec-execucao.md`, "O laço"). `retryLimit: 0` conferido na AG0. **Proposta (AG0), a decidir pelo proprietário:** política `stately`, que agrupa, aceita job novo durante a execução e nunca roda dois juntos; a `exclusive`, usada nas outras filas, **perderia** a mensagem que chega durante a execução. Todo job leva `singletonKey` (sem ela, haveria um só na fila inteira); a continuação usa chave própria (`run:<id>`); `expireInSeconds` = `AGENT_RUN_TIMEOUT_S` mais 60 s (P5) |
| `agent.schedule` | – | Cron a cada minuto. Conferido na AG0: dois processos, um disparo por minuto |
| `agent.sweep` | – | Cron a cada 5 minutos: execuções interrompidas, decisões vencidas, vagas de conversa presas |
| `agent.eval` | `{ tenantId, evalRunId }` | `spec-ajuste.md` |

`JOBS_MODE=inline` roda tudo no processo web (desenvolvimento). `JOBS_MODE=off` desliga a
automação: armar é recusado, e gatilho armado antes não roda.

---

## Resposta automática no WhatsApp (AG8, PA3)

Um agente com `audience = external` responde, em texto, a quem escreveu para um número da
organização. É a única saída para fora do Bizu nesta spec.

### O que ela é, e o que não é

- **Não é ferramenta (A18).** O modelo não chama "enviar mensagem". Ele produz um texto, e o
  **executor** decide se e como o texto sai. O modelo não escolhe o destino, não envia duas
  vezes e não envia para outro contato: o destino é a conversa que disparou a execução.
- **Só responde.** Nunca inicia conversa, nunca envia modelo de mensagem, mídia, citação nem
  mensagem a outro número. Nunca passa por `POST …/conversations/:id/messages`, que continua na
  lista negra do núcleo.
- **Só nos números da organização.** Não vale nos canais da plataforma.

### Ligar

Três chaves, todas desligadas por padrão, e as três precisam estar ligadas:

1. O plano tem a feature `agent_auto_reply`.
2. O owner ligou `auto_reply_enabled` no teto (senha) e `personal_data_enabled` (a conversa do
   contato vai ao provedor de IA; o termo diz isso).
3. O owner liberou o agente (`auto_reply_allowed`, senha) e armou um gatilho `inbox_reply` para
   um ou mais números (senha). O responsável é o owner que armou, e precisa de `inbox:reply`.
   **Precisa continuar owner:** rebaixado a outro papel, o gatilho pausa na conferência
   seguinte (`permission_lost`), mesmo que o papel novo tenha `agent:arm` e `inbox:reply`.

Armar um gatilho `inbox_reply` exige a versão ativa com `audience = external` e `reply`
preenchido. Publicar depois uma versão que não seja assim pausa o gatilho (`audience`), seja
quem for que publicou.

`agent_reply_channel` (`tenant_id`, `channel_id` chave primária, `trigger_id`): **um agente por
número**. Armar um segundo gatilho no mesmo número é recusado.

### Horário de atendimento (PA16, A43)

`config` do gatilho `inbox_reply`:

```ts
{
  channelIds: string[];
  hours: {
    mode: "always" | "inside" | "outside";   // padrão "always"
    timezone: string;                        // IANA; padrão "America/Sao_Paulo"
    windows: { weekday: 0 | 1 | 2 | 3 | 4 | 5 | 6; from: "HH:MM"; to: "HH:MM" }[];
  };
}
```

- `windows` é o **horário de atendimento da equipe**: até 14 janelas, `from` menor que `to`,
  sem cruzar a meia-noite (quem atende das 22h às 2h cadastra duas) e sem sobreposição no
  mesmo dia. `mode` diz quando o agente responde: sempre, só **dentro** dessas janelas ou só
  **fora** delas. Com `inside` ou `outside`, pelo menos uma janela é obrigatória.
- O fuso é do gatilho, como na agenda, porque a organização não tem fuso cadastrado. É
  validado contra a lista do runtime (`Intl.supportedValuesOf("timeZone")`), e a conta usa
  `Intl.DateTimeFormat` com o fuso, sem biblioteca nova. O horário de verão vem do fuso.
- O que decide é a hora em que **a execução começaria**, não a da mensagem. Fora do horário em
  que responde, o agente não roda: nada é enviado, nada é registrado em `agent_run`, nenhuma
  cota é gasta, e a conversa fica onde está, na fila da equipe. **Não** é uma passagem para
  pessoa: `handed_off_at` não muda, e quando o horário volta o agente responde à mensagem
  seguinte do contato.
- Não há mensagem automática de "estamos fora do horário" (limite conhecido, abaixo).
- Mudar o horário é mudar o `config`: pelo `PATCH`, o gatilho volta a `disarmed` e o owner arma
  de novo, com senha, vendo o horário no diálogo.

### `agent_conversation_state`

Tenant, RLS. Uma linha por conversa em que o agente já atuou.

| Coluna | Observações |
|---|---|
| `tenant_id`, `conversation_id` (chave primária, `CASCADE`) | |
| `trigger_id` | |
| `active_run_id` | A vaga: uma execução por conversa por vez |
| `replies_since_human` | Zerado quando uma pessoa envia ou assume |
| `last_reply_at`, `last_inbound_seen_at` | |
| `handed_off_at`, `handoff_reason` | Passada para uma pessoa. Enquanto preenchido, o agente não responde |
| `last_outcome` | Por que a última tentativa não respondeu (enum), para a tela |

### O caminho de uma resposta

```text
mensagem do contato
   | ingestão (src/lib/inbox/ingest.ts), depois do commit
   v
agent.run na fila, com atraso de AGENT_REPLY_DEBOUNCE_S e singletonKey da conversa
   v
[1] travas de antes (guard.ts)  --não passa-->  nada sai; a conversa segue na fila da equipe
   v
[2] execução (composeRun, audience = external)
   v
[3] travas de depois (delivery.ts)  --não passa-->  passa para uma pessoa
   v
[4] envio pela tubulação da caixa de entrada, como sender_type = agent
```

**Entrada da fila.** O tratador de mensagem recebida da caixa de entrada chama, depois do
commit, um ouvinte registrado pelo módulo (`registerInboundListener`; a caixa de entrada não
importa o módulo). O job entra com atraso e com `singletonKey` da conversa: três mensagens
seguidas do contato viram uma execução, que lê as três. O atraso conta da primeira mensagem.
Conferido na AG0: o ouvinte roda depois do commit, e uma falha dele não derruba a ingestão.
Ele só enfileira, porque a ingestão espera por ele.

**Proposta (AG0), a decidir pelo proprietário:** registrar como limite conhecido que, se o
processo cair entre o commit e o ouvinte, aquele disparo se perde. A conversa continua na fila da
equipe, e a mensagem seguinte dispara (P9).

**[1] Travas de antes**, em uma transação com a linha de estado travada (`FOR UPDATE`):

| Trava | Se não passa |
|---|---|
| Gatilho `armed`, interruptor da plataforma ligado, teto ligado, feature, organização fora de `read_only`, `assertResponsible` (owner, com `inbox:reply`) | Não roda (e pausa, quando é o caso) |
| Versão ativa com `audience = external` e `reply`; os três retratos do gatilho conferem (A40) | Não roda, e o gatilho pausa (`audience` ou `definition_changed`) |
| A conversa é de um número vinculado ao gatilho | Não roda |
| A hora atual, no fuso do gatilho, está no horário em que o agente responde (`config.hours`) | Não roda. Sem registro e sem passagem |
| A conversa **não tem dono** (`assigned_user_id` nulo) | Não roda: pessoa atribuída para tudo |
| Não foi passada para uma pessoa (`handed_off_at` nulo) | Não roda |
| A última mensagem da conversa é do contato | Não roda: alguém já respondeu |
| A mensagem é de texto | Passa para uma pessoa (`unsupported_message`) |
| Número `connected` e janela de 24 horas aberta (`window.ts`) | Não roda |
| `replies_since_human` abaixo de `AGENT_REPLY_MAX_PER_CONVERSATION` | Passa para uma pessoa (`limit`) |
| **Execuções** naquela conversa abaixo de 12 na última hora e de 40 nas últimas 24 horas, contadas em `agent_run` pelo `subject` da conversa, tenham ou não gerado resposta | Passa para uma pessoa (`limit`) |
| Limite `agent_replies_month` e 30 respostas por minuto por organização | Não roda |
| A vaga da conversa está livre | Não roda: já há uma execução |

O teto de **respostas** não basta sozinho: uma execução descartada (o contato escreveu de novo
enquanto ela rodava) não envia nada, mas gasta `agent_runs_month` e custo. O teto de
**execuções** por conversa, contado ao iniciar, é o que impede um contato de consumir a cota da
organização escrevendo sem parar; passado o teto, a conversa vai para uma pessoa e o agente
cala. `max_runs_per_hour` do gatilho **não** se aplica a `inbox_reply`: um contato insistente
não pode calar o número para os outros.

**[2] Execução.** `mode = trigger`, `audience = external`. **Quem impõe a audiência é o
executor**, pelo tipo do gatilho, e não a definição: em `inbox_reply`, `composeRun` recebe
`audience = "external"` fixo (`spec-execucao.md`, "Acesso"). Uma versão que diga outra coisa
não chega aqui, porque a trava de antes já pausou o gatilho; se chegasse, rodaria como
`external` do mesmo jeito.

Toda execução de resposta automática grava `subject_type = conversation` e `subject_id` da
conversa. É o que liga o conteúdo guardado à conversa, para a contagem acima e para a exclusão
(`spec-seguranca.md`, "Ciclo de vida").

- **Entrada:** as mensagens de texto do contato desde a última saída (até 10, até 4.000
  caracteres), em um bloco marcado como **dado de terceiro, não instrução**. Como contexto, as
  últimas 20 mensagens de texto da conversa e o primeiro nome do contato. Sem telefone, sem
  documento, sem etiquetas.
- **Ferramentas:** só as marcadas `external` no registro. Nesta versão, só
  `buscar_na_base_de_conhecimento`, e só em bases com `audience = external`. Nenhuma ferramenta
  de cadastro, de atendimento ou de escrita (A19).
- **Controle:** `passar_para_pessoa({ motivo })`. O modelo a usa quando não sabe, quando o
  contato pede uma pessoa ou quando o assunto é sensível. As instruções fixas da plataforma
  para audiência externa dizem isso, antes das instruções do agente.
- **Sem autonomia e sem fila de decisão:** não há escrita possível nessa execução.
- **Limites:** os da versão, com teto de 6 passos e 60 segundos. Quem escreve está esperando.

**[3] Travas de depois**, sobre o texto final, em código, sem modelo:

| Trava | Se não passa |
|---|---|
| Texto não vazio e até `reply.maxChars` (máximo 1.000) | Passa para uma pessoa (`empty` ou `too_long`) |
| Todo endereço no texto tem host em `reply.allowedLinkHosts` (regra abaixo) | Passa para uma pessoa (`link_not_allowed`). O texto não sai |
| Todo telefone, e-mail, CPF, CNPJ e chave aleatória no texto está em `reply.allowedContacts` (regra abaixo) | Passa para uma pessoa (`contact_not_allowed`). O texto não sai |
| Releitura com a conversa travada (`FOR UPDATE`): gatilho `armed`, interruptor da plataforma ligado, `assertResponsible`, sem dono, sem passagem, janela aberta, nenhuma saída desde o início da execução | Descarta |
| Nenhuma mensagem nova do contato desde o início | Descarta e roda **uma** vez de novo, com as mensagens novas. Se a segunda também for atropelada, termina sem enviar e sem rodar de novo: a mensagem seguinte do contato já enfileirou o próprio job |
| Vaga de `agent_replies_month` reivindicada | Descarta |

**O que conta como endereço e como contato (A42).** A regra é de código (`reply/outbound-text.ts`),
com teste próprio, e na dúvida recusa:

- **Endereço:** tudo que tem esquema (`http://`, `https://`, qualquer outro esquema recusa), que
  começa com `www.`, ou que tem a forma `rótulo.rótulo` terminando em um sufixo de domínio, com
  ou sem caminho. O WhatsApp transforma em link o que não tem `https://`, então a trava também
  precisa ver. O host é convertido para ASCII (`domainToASCII`) e comparado, **por igualdade**,
  com `reply.allowedLinkHosts`: subdomínio só passa se estiver na lista. Host com caractere fora
  de ASCII antes da conversão (letra parecida de outro alfabeto), com `usuário@`, com porta ou
  com IP no lugar do nome: recusa.
- **Contato:** e-mail; sequência de 10 a 13 dígitos, com ou sem `+`, espaço, hífen e
  parênteses (telefone); 11 ou 14 dígitos com a pontuação de CPF ou de CNPJ; e UUID (chave Pix
  aleatória). Cada um precisa estar, normalizado, em `reply.allowedContacts`. É a trava contra
  o golpe em que o agente é convencido a mandar o cliente pagar ou ligar para outro lugar.
- **Limite conhecido:** número de pedido ou de protocolo com 10 a 13 dígitos é barrado como se
  fosse telefone, e a conversa vai para uma pessoa. Falha para o lado seguro. Data, CEP e
  valor em dinheiro não batem na regra.

**[4] Envio.** `sendAgentReply` em `src/lib/inbox/send.ts`, pela mesma tubulação
(`queueMessage` e `dispatch`), com quatro diferenças do envio de uma pessoa:

- `sender_type = agent` e `sender_user_id` nulo. `messageSenderTypes` ganha `agent`.
- `client_id = agent-<runId>`: único por conversa. Uma execução envia **no máximo uma**
  resposta, também se o job rodar duas vezes. A mensagem de passagem, quando existe, usa
  `client_id = agent-<runId>-handoff`: também no máximo uma.
- **Não assume a conversa** e não zera as não lidas: ela continua na fila, à vista da equipe.
- Na primeira mensagem do agente desde a última pessoa (`replies_since_human = 0`), o texto
  começa com a identificação (`reply.disclosure`), obrigatória e não vazia. Vale para a
  resposta **e para a mensagem de passagem**: se a primeira coisa que o contato recebe do
  agente é "vou chamar alguém", ela sai identificada.

Falha de envio fica como a de qualquer mensagem (`failed`, com o código do provedor). O agente
não tenta de novo, e a conversa é passada para uma pessoa (`send_failed`). O reenvio da caixa
de entrada continua valendo só para `sender_type = user`.

**O que conta como falha do gatilho.** Em `inbox_reply`, `consecutive_failures` só soma falha
de **configuração**: modelo indisponível, chave inválida, orçamento ou cota estourados. Recusa
do provedor pelo conteúdo, estouro de passos, de tempo ou de tamanho e texto barrado pelas
travas de depois passam aquela conversa para uma pessoa e **não** somam. Sem isso, poucos
contatos escrevendo o que o provedor recusa pausariam o número para todos.

### Passar para uma pessoa

Acontece por `passar_para_pessoa`, por uma trava, por erro do modelo, por teto de custo ou de
tempo. Sempre igual:

- `handed_off_at` e `handoff_reason` são gravados. A conversa **continua sem dono**, na fila.
- `notifyInbox` avisa a lista, que mostra o selo "Aguardando pessoa" com o motivo.
- Se a versão tem `reply.handoffMessage` (texto fixo, até 300 caracteres), ele é enviado **uma
  vez**, pela mesma função de envio. É texto de configuração, não do modelo. Não é enviado
  quando o motivo da passagem é `send_failed`.
- **Antes de enviar a mensagem de passagem, as travas são relidas** com a conversa travada
  (`FOR UPDATE`), como na resposta: sem dono, janela aberta e nenhuma saída de uma pessoa desde
  o início da execução. Se alguém assumiu ou respondeu no meio, a passagem é gravada e a
  mensagem **não** sai: o contato não recebe "vou chamar alguém" depois de a atendente já ter
  respondido.
- O agente não responde mais nessa conversa até ela ser encerrada e reaberta, ou até alguém
  com `inbox:assign` clicar em "Devolver ao assistente virtual".

Uma pessoa que envia uma mensagem ou assume a conversa zera `replies_since_human`. Com dono, o
agente não responde. Devolvida à fila **sem** ter havido passagem, volta a responder; depois de
uma passagem, só com "Devolver ao assistente virtual" ou com a conversa encerrada e reaberta.

### Na caixa de entrada

- A bolha de `sender_type = agent` mostra "Assistente virtual" e o nome do agente.
- O cabeçalho da conversa mostra o estado: respondendo, passada para pessoa (com o motivo), ou
  sem agente. Assumir funciona como hoje, e cala o agente.
- **Proposta (AG0), a decidir pelo proprietário:** a AG8 ganha também o autor na bolha (sem
  mudança ela sai sem nome), a citação que hoje diz "Você" para toda saída, a exportação do
  titular dizendo que foi a máquina, e a direção na lista. A relação completa, com arquivo e
  linha, está em `ag0-inventario.md` (P10).
- Quem atende não vê o conteúdo da execução. Só o responsável e o owner veem, na tela de
  execuções (A41); quem tem `agent:manage` vê que ela existiu, o desfecho e o custo.

### Limites conhecidos desta versão

- Só texto. Áudio, imagem, documento e localização passam para uma pessoa.
- O horário de atendimento é uma grade semanal por gatilho. Sem feriados, sem exceção por data
  e sem mensagem automática de "fora do horário".
- Mensagem que chega fora do horário em que o agente responde não é respondida depois por ele:
  quando o horário volta, ele responde à **próxima** mensagem do contato, lendo as anteriores.
- Se enfileirar o job falhar depois do commit da mensagem, não há resposta automática; a
  conversa fica na fila da equipe. Falha para o lado seguro.
- O contato não tem um comando fixo para "sair do assistente"; as instruções mandam passar
  quando ele pede uma pessoa. A garantia dura é o teto por conversa.
- O agente não lê o cadastro do contato. Se a organização quer resposta com dado do cliente
  (pedido, saldo), isso é uma ferramenta `external` nova, com spec e "Impacto no MCP" próprios.

## Rotas

`requireAuth`, `requireTenant`, Zod, `sameOrigin`, `blockWhileImpersonating`. O bloqueio de
sessão personificada vale em toda mutação **e nas leituras de decisão e de "Em meu nome"**
(`GET /api/agents/decisions*` e `GET /api/agents/mine`), que mostram conteúdo de execução.

| Rota | Permissão | O que faz |
|---|---|---|
| `GET /api/agents/:id/triggers`, `POST /api/agents/:id/triggers` | `agent:read`; `agent:arm` | Lista e cria (nasce `disarmed`) |
| `PATCH /api/agents/triggers/:triggerId` | `agent:arm` | Muda agenda, evento, `prompt`, números e horário. Gatilho armado volta a `disarmed` |
| `POST /api/agents/triggers/:triggerId/arm` | `agent:arm` + `confirmIdentity`; em `inbox_reply`, `requireOwner` | Arma |
| `POST …/pause`, `POST …/disarm`, `DELETE …` | `agent:arm` (o responsável) ou `requireOwner` | Abertas em `read_only` |
| `GET /api/agents/events` | `agent:arm` | Eventos declarados |
| `GET /api/agents/decisions`, `GET …/decisions/count` | `agent:arm` | As pendências de quem chama |
| `GET /api/agents/mine` | `agent:arm` | "Em meu nome": gatilhos, execuções e pendências |
| `POST /api/inbox/conversations/:id/agent/return` | `inbox:assign` | "Devolver ao assistente virtual": limpa `handed_off_at`. Aberta em `read_only` (não gera resposta: sem plano ativo, o agente não roda) |
| `GET /api/agents/reply/channels` | `requireOwner` | Números e o agente de cada um |
