# SPEC, parte 5: ajuste por exemplos, avaliação e exportação

- **Índice:** `spec.md`. **Fases:** EV1 (exemplos), EV2 (avaliação em lote e comparação), EV3
  (exportação JSONL).
- **Pasta:** `src/lib/agent-tuning/`. Módulo `agent_tuning`, ligado por `AGENT_TUNING_ENABLED`.
  Depende do módulo `agents`.

## Por que não é fine-tuning (PA7, A31)

O pedido original falava em fine-tuning. A documentação dos cinco provedores, lida em
2026-12-24 (`spec-referencias.md`), diz:

| Provedor | Treino de modelo por API |
|---|---|
| OpenAI | Encerrado em 15/12/2026. Os endpoints respondem 410; modelos já treinados funcionam até o modelo base ser desligado |
| Google, Gemini API | Não tem desde maio de 2025 |
| Anthropic | Não tem na API |
| xAI | Não tem |
| OpenRouter | Não tem |
| Google, Vertex AI | **Tem**, mas é outro produto: projeto no Google Cloud, Cloud Storage e outra autenticação. Não é um dos cinco provedores do projeto |

A própria OpenAI indica, no lugar, exemplos nas instruções com os dados de treino guardados.
É o que esta fatia entrega, com o que falta para isso ser confiável: **medida**. E deixa a
porta aberta: os exemplos saem em JSONL, no formato que um treino externo aceita.

O que **não** existe aqui: envio de conjunto a provedor, acompanhamento de treino e modelo
ajustado no catálogo. `ai_model` não muda por causa desta fatia.

## Exemplos (EV1)

Um exemplo é um par "entrada, resposta ideal", aprovado por uma pessoa.

### `agent_example`

Tenant, RLS.

| Coluna | Observações |
|---|---|
| `id`, `tenant_id`, `agent_id` (`CASCADE`) | |
| `input`, `output` | Até 2.000 caracteres cada |
| `source` | `manual`, `playground`, `run`, `import` |
| `source_run_id` | Sem FK |
| `status` | `draft`, `approved`, `archived` |
| `position` | Ordem entre os aprovados |
| `pii_flags` | text[], de `findPersonalData` (`src/lib/privacy/patterns.ts`, núcleo: este módulo não depende do `knowledge`). Só aviso |
| `approved_by`, `approved_at`, `created_by`, `created_at` | |

### De onde vem um exemplo (A33)

| Origem | Quem pode | Observação |
|---|---|---|
| Digitado | `agent:manage` | |
| Uma execução do playground | Quem a rodou | O botão "virar exemplo" leva entrada e saída para edição |
| Uma execução registrada (`action` ou `trigger`) | `agent:manage` **e** poder ler o conteúdo dela: a pessoa da execução ou o owner (A41) | Só dentro do prazo do conteúdo. A tela avisa que o texto pode ter dado de cliente e mostra os sinais da varredura |
| Arquivo JSONL | `agent:manage` | Até 200 linhas; entram como `draft`. Linha com cara de credencial (`findCredentials`) é recusada |
| **Conversa do chat** | **Ninguém** | A conversa é privada da pessoa (C18). Não há caminho, nem para a própria pessoa por atalho: ela copia o texto se quiser |

Todo exemplo nasce `draft`. Só `approved` conta. Aprovar é um clique de quem tem `agent:manage`,
depois de ler o texto: é o filtro humano contra dado pessoal e contra exemplo ruim.

**(EV1)** Aprovar leva o `contentHash` do texto lido (409 `AGENT_EXAMPLE_CHANGED`); editar devolve o exemplo a
rascunho; a credencial é recusada em toda entrada, não só na importação; cada agente guarda até 500 exemplos; o
JSONL aceita `{"input","output"}` e `{"messages":[...]}`.

**(EV1, decisão do proprietário em 2026-12-26)** Excluir um cliente **não** apaga o exemplo que veio de uma
execução sobre ele. O exemplo fica até alguém apagá-lo, ou apagar o agente ou a organização.

### Como entram no agente

- `composeRun` monta o bloco "Exemplos" com os aprovados, em ordem de `position`, até **8
  exemplos** e **6.000 caracteres**. O que não cabe fica de fora, e a tela diz quais entraram.
- O bloco vem depois das instruções do agente e antes do contexto, em ordem estável (cache de
  prompt). O texto do exemplo entra marcado como exemplo, não como histórico da conversa.
- **Exemplo não é versionado com o agente**, mas toda execução registra o hash do bloco usado
  (`agent_run.examples_hash`). Mudar os exemplos muda o comportamento sem publicar
  versão: por isso a tela de exemplos avisa "isto vale na próxima execução" e sugere rodar a
  avaliação.
- **Exemplo aprovado muda o que um gatilho armado faz.** Aprovar, arquivar, editar ou reordenar
  um exemplo aprovado de um agente com gatilho armado (dele ou de quem o usa como sub-agente)
  segue a regra da A40: se quem mexe é o responsável do gatilho, o retrato
  (`armed_examples_hash`) é atualizado; se é outra pessoa, o gatilho pausa com
  `definition_changed`. A tela diz antes: "isto pausa o gatilho de `<pessoa>`".
- Com o módulo desligado ou apagado, o bloco some. O agente roda sem exemplos.
- Agente `external` também usa exemplos. É onde eles mais ajudam (tom de resposta ao cliente).

## Avaliação (EV2)

### Tabelas

Tenant, RLS.

**`agent_eval_case`**: `id`, `tenant_id`, `agent_id` (`CASCADE`), `name`, `input` (até 4.000
caracteres), `subject_type`, `subject_id` (opcionais), `checks` (jsonb), `judge_rubric` (texto,
opcional), `enabled`, `created_by`, `created_at`.

**`agent_eval_run`**: `id`, `tenant_id`, `agent_id`, `target` (`draft` ou o id da versão),
`definition_hash`, `examples_hash`, `model_ref`, `overrides`, `status` (`queued`, `running`,
`done`, `failed`, `cancelled`), `total`, `passed`, `failed`, `errors`, `cost_micro_usd`,
`created_by`, `created_at`, `finished_at`.

**`agent_eval_result`**: `id`, `tenant_id`, `eval_run_id` (`CASCADE`), `case_id`, `agent_run_id`,
`status` (`passed`, `failed`, `error`), `details` (jsonb: cada checagem e o motivo),
`judge_passed`, `judge_reason`.

### Checagens (A32)

Determinísticas, sem modelo, avaliadas sobre a execução registrada:

| Checagem | Passa quando |
|---|---|
| `contains`, `not_contains` | A resposta final contém, ou não contém, o texto (sem diferenciar maiúsculas e acentos) |
| `matches` | A resposta casa com a expressão regular (com limite de tempo de avaliação) |
| `called_tool`, `did_not_call` | A ferramenta foi, ou não foi, chamada |
| `tool_order` | As ferramentas foram chamadas na ordem dada |
| `max_tool_calls`, `max_steps` | Contagem dentro do teto |
| `no_tool_errors` | Nenhuma ferramenta devolveu erro |
| `delegated_to`, `did_not_delegate` | Delegou, ou não, ao sub-agente |
| `handed_off` | A execução passou para uma pessoa (agentes `external`) |
| `used_source` | Algum trecho da base ou do documento citado voltou na busca |

A ideia das checagens vem dos `checks` do Mastra (`spec-referencias.md`); o código é do Bizu.

**Juiz por modelo, opcional.** Um caso pode ter `judge_rubric` ("a resposta explica o prazo de
troca sem prometer reembolso"). O juiz roda por `generateModel`, com `purpose = eval`, saída
estruturada `{ passed, reason }`, e um modelo escolhido na avaliação. O resultado aparece ao
lado das checagens, marcado **"indicativo"**: não entra na contagem de aprovados. Motivo: juiz
custa, varia entre rodadas e pode ser enganado pelo texto que avalia. A resposta avaliada vai
ao juiz marcada como dado.

### O lote

`POST /api/agents/:id/eval-runs`, corpo `{ target, caseIds?, overrides?, judgeModel? }`.

- Entra na fila `agent.eval`. Cada caso é uma execução `mode = eval`, pelo mesmo `composeRun`,
  **sempre em simulação** (A13): leitura real, escrita simulada. Avaliar não altera cadastro.
- Até 200 casos por lote, 2 em paralelo por organização, em vaga própria: avaliação não disputa
  as 4 vagas das execuções sem pessoa. O principal é o de quem pediu o lote. Cada caso consome `agent_runs_month`; o lote é
  recusado na entrada se o que resta do mês não cobre os casos, e a tela mostra a conta antes.
- O lote respeita o teto diário do item 2. Teto estourado no meio: o lote termina `failed`,
  com os casos que rodaram.
- A execução de cada caso guarda conteúdo com o prazo normal, e é ligada ao resultado. O
  resultado (passou, falhou, cada checagem) é de quem tem `agent:manage`; o **conteúdo** da
  execução do caso segue a A41: só quem pediu o lote e o owner. O juiz, quando há, grava o
  `run_id` da execução do caso em `ai_usage`, e o custo dele entra no teto mensal.
- Cancelar: `POST …/eval-runs/:id/cancel` para os casos ainda não começados.

### Comparação

`GET /api/agents/:id/eval-runs/compare?a=&b=` devolve, por caso: o resultado em cada lote e a
mudança (`passou a falhar`, `passou a passar`, `igual`). A tela destaca regressões. É o que
responde "a versão nova piorou alguma coisa?".

**Aviso de publicação.** Publicar uma versão cujo `definition_hash` não tem lote `done` mostra
"esta versão não foi avaliada", com o atalho para rodar. É aviso, não bloqueio: organização
sem casos de teste não fica impedida de publicar.

## Exportação (EV3)

`POST /api/agents/:id/examples/export`, corpo `{ format, includeInstructions }` mais os campos
de `confirmIdentitySchema`, com `agent:manage` e `confirmIdentity`, 5 por hora por pessoa. É `POST` porque
`confirmIdentity` pede a senha (e o código do 2FA), e senha não vai em endereço. A resposta é
o arquivo, com `Cache-Control: no-store`.

| Formato | Linha |
|---|---|
| `messages` | `{"messages":[{"role":"system","content":"…"},{"role":"user","content":"…"},{"role":"assistant","content":"…"}]}`: o formato de conversa que os treinos da OpenAI usavam e que outras plataformas aceitam |
| `contents` | `{"systemInstruction":{…},"contents":[{"role":"user","parts":[{"text":"…"}]},{"role":"model","parts":[{"text":"…"}]}]}`: o formato de treino supervisionado do Vertex AI |

- Só exemplos `approved`. As instruções do agente entram como mensagem de sistema, se a pessoa
  marcar a opção.
- A tela mostra os sinais da varredura de dado pessoal antes de baixar, e o texto: "o arquivo
  sai do Bizu; o que você faz com ele é responsabilidade da organização".
- Auditoria `agent.examples_exported`, com a contagem e o formato.
- O Bizu **não envia** o arquivo a provedor nenhum. Os formatos foram lidos nas páginas dos
  provedores por resumo; a EV3 confere de novo antes de fixar.

## Rotas

`requireAuth`, `requireTenant`, Zod em `src/lib/schemas/agent-tuning.ts`, `sameOrigin`,
`blockWhileImpersonating` **em todas, leituras incluídas** (exemplos, casos e resultados
guardam texto de execução). Com `AGENT_TUNING_ENABLED` diferente de `true`, 404. Todas exigem
`agent:manage`.

| Rota | O que faz |
|---|---|
| `GET/POST /api/agents/:id/examples`, `PATCH/DELETE /api/agents/:id/examples/:exampleId` | Cadastro |
| `POST /api/agents/:id/examples/:exampleId/approve`, `…/archive` | |
| `PUT /api/agents/:id/examples/order` | Ordem dos aprovados |
| `POST /api/agents/:id/examples/import` | JSONL, até 200 linhas |
| `POST /api/agents/runs/:runId/promote` | Vira exemplo ou caso de teste (corpo `{ as }`, com `example` ou `case`). Só para quem pode ler o conteúdo da execução (A41); para os demais, 404 |
| `POST /api/agents/:id/examples/export` | EV3 |
| `GET/POST /api/agents/:id/eval-cases`, `PATCH/DELETE …/:caseId` | Casos |
| `GET/POST /api/agents/:id/eval-runs`, `GET …/:evalRunId`, `POST …/:evalRunId/cancel` | Lotes |
| `GET /api/agents/:id/eval-runs/compare` | Comparação |

Todas entram na lista negra de ferramentas: nenhum agente cria exemplo, caso ou lote (A37). Um
agente que aprova os próprios exemplos reescreveria as próprias instruções.

## LGPD

- Exemplo e caso de teste são texto escrito ou aprovado por pessoa da organização. Entram na
  exportação da organização e são apagados com o agente e com a organização
  (`src/lib/lgpd/agent-data.ts`).
- A varredura de padrões (`cpf`, `cnpj`, `card`, `email`, `phone`) só avisa. Quem decide é quem
  aprova.
- Exemplo aprovado **vai ao provedor de IA a cada execução** do agente. A tela de exemplos diz
  isso no topo.
- Anonimizar uma pessoa da equipe zera `created_by` e `approved_by`; o texto fica, porque é da
  organização.
