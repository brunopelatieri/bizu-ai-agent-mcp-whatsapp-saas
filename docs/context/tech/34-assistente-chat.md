# Assistente de chat

- **Escopo:** conversa com a IA da equipe em `/app`, do proprietário da plataforma em `/admin` e do cliente em `/portal`: turno, gravação, configuração da organização, LGPD e telas. A chamada ao modelo, a cota e os tetos estão em `tech/33-ia-modelos.md`.
- **Specs relacionadas:** `docs/specs/assistant-chat/spec.md` (índice), `spec-conversa.md`, `spec-seguranca.md`, `spec-interface.md`
- **Paths do código:** `src/lib/ai-chat/`, `src/lib/ai/ui-stream.ts`, `src/lib/ai/tool-adapter.ts`, `src/api/ai-chat.ts`, `src/lib/schemas/ai-chat.ts`, `src/lib/lgpd/ai-data.ts`, `src/components/ai-chat/`, `src/components/ai/`, `src/routes/app.assistant.tsx`, `src/routes/app.settings.ai.tsx`, `src/routes/admin/assistant.tsx`, `src/routes/portal/assistant.tsx`, `src/pages/portal/assistant-page.tsx`, `drizzle/0042_assistente_chat.sql`, `tests/db/ai-chat-*.test.ts`, `tests/db/ai-keys.test.ts`

## Estado

Fases AC2, AC3 (ferramentas de consulta), AC4 (escrita com confirmação), AC6 (assistente do `/admin`), AC7 (chave própria), AC8 (portal do cliente) e AC9 (anexos) feitas. O
assistente **consulta** os dados da organização nas áreas que o owner liga e, com o interruptor "criar e editar", **propõe** alterações
que só o clique da pessoa faz. No `/admin` e no portal ele só consulta. Falta a exclusão (AC5). O que segue descreve o `/app`; o que muda está em "Assistente da administração" e "Assistente do portal".
**O do portal** nasce desligado em cada organização: o aviso ao cliente foi aprovado em 2026-12-26 (`APPROVED`, `terms.ts`).

## O que precisa estar ligado para conversar

Tudo falha fechado, nesta ordem: `AI_CHAT_ENABLED` (404) → sessão e organização → permissão `ai_chat:use` → fora de
personificação → feature `ai_chat` no plano, chat ligado pelo owner e **termo na versão vigente** (`AI_DISABLED`) → aviso
aceito pela pessoa naquela organização (`AI_NOTICE_REQUIRED`) → mensagens por minuto (`AI_RATE_LIMITED`) → modelo e chave
→ teto do dia → conversa livre → vaga do mês. A vaga é a última: nenhuma recusa anterior a gasta.
Com a chave própria da organização, o teto do dia e a vaga não se aplicam.

## Arquivos de `src/lib/ai-chat/`

| Arquivo | Faz |
|---|---|
| `routes/app.ts`, `routes/settings.ts`, `routes/keys.ts` | `/api/ai/*` da equipe, da gestão e da chave própria |
| `routes/admin.ts`, `platform/` | `/api/admin/ai/*` do assistente da administração: guardas, interruptor, autoridade e plano do turno |
| `routes/portal.ts`, `portal/` | `/api/portal/ai/*` do cliente: guardas, plano do turno e o erro que ele pode ver |
| `routes/conversation.ts` | As rotas de conversa que `/app`, `/admin` e `/portal` montam (`mountConversation`); as guardas são de quem monta |
| `turn.ts` | Motor do turno: do pedido autorizado ao stream e à gravação. `runTurn` é o da equipe; `startTurn`, o comum |
| `turn-lock.ts` | Turno único por conversa, dois por pessoa (um, no portal), o limite do dia do cliente, parada, turno vencido |
| `thread-store.ts` | Lê e escreve `ai_thread` e `ai_message`, sempre com o dono (`tenantId` nulo: o `/admin`) |
| `authority.ts` | Relê sessão, vínculo, permissão, plano, interruptor e áreas enquanto o turno roda |
| `sets.ts`, `tools.ts` | As áreas que existem e as ligadas; o principal e as ferramentas do turno |
| `decisions.ts`, `decision-parts.ts` | O clique no cartão: confirmar e cancelar; o pedido e o desfecho dentro da mensagem gravada |
| `visible-parts.ts` | O que a tela recebe de uma conversa gravada: sem o resultado das ferramentas, com o cartão de quem alcança a ferramenta |
| `screen-context.ts` | O registro aberto na tela, junto da pergunta |
| `activity.ts` | A "Atividade" do owner, lida de `tool_call` |
| `history.ts`, `instructions.ts` | O que vai ao modelo |
| `attachments.ts`, `attachment-store.ts`, `pdf.ts` | Envio, conferência e leitura dos anexos; a tabela `file`; contagem de páginas em worker |
| `settings-store.ts`, `terms.ts` | Configuração da organização, termo do owner e aviso da pessoa |
| `composer.ts` | Ponto de registro do módulo dos agentes (`registerTurnComposer`) |

`src/lib/ai/ui-stream.ts` é a ponte com o protocolo do AI SDK: filtra por **lista do que passa**. Raciocínio, fontes e
metadados do provedor não chegam ao navegador nem ao banco.

## O turno

1. `POST /api/ai/chat` leva só `threadId` (gerado no navegador), `kind`, o texto e o `fileId` de cada anexo. Histórico, instruções e modelo saem do servidor.
2. `acquireTurn` trava a pessoa e o vínculo, cria ou toma a conversa e conta os turnos dela em **todas** as organizações.
3. Vaga do mês, depois a pergunta e a resposta vazia (`streaming`) gravadas **antes** de falar com o provedor.
4. A resposta é gravada a cada passo e no fim. Toda gravação exige `active_turn_id` igual ao do turno.
5. O servidor consome o stream até o fim: fechar a aba não interrompe. Reabrir a conversa **consulta** (a cada 2 s); não há retomada de stream.
6. Parar é `POST …/threads/:id/stop`: aborta no processo e marca no banco, que outro processo lê em até 2 s.

| Desfecho | `ai_message.status` | Vaga |
|---|---|---|
| Terminou | `complete` | gasta |
| Pessoa parou, ou a autoridade caiu | `stopped`, com o que saiu | gasta |
| Erro antes do primeiro pedaço | `error` | **devolvida** (`releasesMessage`) |
| Erro no meio, tempo esgotado | `error`, com o que saiu | gasta |
| Processo caiu | `error` / `AI_INTERRUPTED`, na próxima leitura ou pergunta | gasta |

Turno vencido: `AI_TURN_TIMEOUT_S` + 30 s. `kind: "continue"` não gasta vaga e só vale com `pending_continue` gravado pelo
servidor (até 5 seguidas), o que só o **Confirmar** faz. A resposta segue na mesma mensagem.

As instruções (`instructions.ts`) dizem, no turno sem ferramentas, que a proibição de inventar vale para dados da
organização e das pessoas: sem isso, a regra fixa "use só dados das ferramentas" fazia o modelo recusar até escrever um texto.
Tempo de resposta medido e roteiro manual: `docs/guides/assistente-ia.md`.

## Ferramentas

`tools.ts` monta, a cada turno, o principal (`via: "assistant"`, `viaId` = a conversa, `budgetKey` = pessoa e organização) e o
acesso; `selectTools` (escopo `tenant`) escolhe, e `src/lib/ai/tool-adapter.ts` converte para o AI SDK sem conhecer nome de
ferramenta nem de conjunto. Ferramenta nova do catálogo aparece aqui sem mudar nada. **Quem autoriza é a rota**, pelo
despachante (`37-ferramentas.md`).

- **Teto do owner** (`ai_tenant_setting.sets` e `personal_data_enabled`, colunas desde a `0042`): `basico` sempre; o resto
  nasce desligado. Área com dado pessoal (`PERSONAL_DATA_SETS`) só com o interruptor, que pede senha para ligar; desligá-lo
  tira as áreas. Só é oferecida a área de módulo ligado e com ferramenta. `write_enabled` abre a escrita e também pede senha para
  ligar; configuração e exclusão ficam fechadas no código.
- **Limites:** `AI_MAX_STEPS` passos e `MAX_TOOL_CALLS` (**16**) chamadas por turno, contadas também dentro do mesmo passo,
  `MAX_TOOL_OUTPUT_BYTES` (**128 KB**) de resultado somados (o que não cabe vira `resposta_grande_demais`), mais os freios do
  núcleo e o teto de gasto do turno, que só age entre passos. Nenhuma transação fica aberta enquanto o modelo responde.
- **Autoridade:** relida antes de cada passo **e** de cada ferramenta. Perder qualquer ferramenta que o turno tinha o encerra
  (`stopped`): o que já foi lido está no contexto do modelo.
- **Modelo sem a capacidade `tools`** só conversa, não recebe as chamadas antigas do histórico, e a tela avisa. O reserva sem ela não assume.
- **Resultado:** vai inteiro ao modelo como texto de ferramenta; o que é de terceiros, em `third_party_content`. Na conversa fica até
  8 KB: os textos longos encurtam e o JSON segue legível.
- **Acesso perdido depois da consulta:** `buildHistory` só reenvia resultado de ferramenta que a pessoa alcança **neste** turno, e
  `GET threads/:id` não devolve resultado, só o código da recusa e as "Fontes" (estas, com a área e a permissão vigentes).
  **Limites conhecidos** (revisão da AC3, risco baixo, aceitos sem mudar o código):
  - A conferência é por ferramenta, não por registro. Por isso o resultado do conjunto `atendimento` só vale na pergunta em que foi lido
    (`INBOX_TOOLS`, `mayChange`): a conversa pode ter passado para outro atendente. Nas outras áreas vale também na seguinte.
  - Os argumentos das chamadas (busca, id) e o texto que o assistente escreveu com o dado ficam na conversa e no histórico.
- **Contexto de tela:** o corpo leva só `{ kind, id }` (cliente, conversa ou base). Vai junto da pergunta, só se a área estiver ligada,
  e não é gravado. Não dá acesso: a ferramenta confere o id como qualquer outro.
- **Registro:** uma linha em `tool_call` por chamada, sem argumento nem resultado. `GET /api/ai/activity` a mostra ao owner, sem dizer a conversa.
- **"Fontes":** saem do resultado da busca na base, nunca do texto do modelo (`sourcesOf`, `tool-parts.ts`), com link interno.

Custo da lista e roteiro com provedor real: `docs/guides/assistente-ia.md`.

## Escrita com confirmação

O modelo chama a ferramenta; o núcleo grava o pedido e nada muda (`37-ferramentas.md`, "Confirmação por clique"). O turno para, e a tela
desenha o cartão com o resumo, **Confirmar** e **Cancelar**.

- **Confirmar** (`POST …/threads/:id/confirmations/:confirmationId/confirm`, corpo ignorado): relê a autoridade, trava a conversa pelo dono,
  acha o pedido na **última** mensagem e toma a conversa como um turno (`active_turn_id`). Ferramenta e argumentos saem da parte gravada, e o
  acesso é o de agora: teto que o owner baixou depois do pedido vale no clique. Depois grava o desfecho e `pending_continue`.
- **Nenhuma transação fica aberta** enquanto a ferramenta roda. Se o processo cair no meio, a próxima leitura da conversa solta o
  turno vencido e põe no cartão o que o registro diz (`repairRequest`): feito, falhou ou desconhecido, sem repetir.
- **Cancelar** (`…/refuse`) encerra o pedido, não chama o modelo e não abre continuação. Fica aberta em `read_only`.
- **Escrever outra coisa** cancela o pedido na mesma transação da pergunta (`addQuestion`). "Sim" digitado não confirma nada.
- **Dois cliques:** com o primeiro em curso, `AI_THREAD_BUSY`; depois, a resposta é a decisão já tomada.
- **Pedido de outra pessoa, conversa ou mensagem antiga** é 404. Assistente de qualquer origem é recusado (`personOnly`).
- **Na mensagem:** a parte guarda em `output` o desfecho, que o modelo lê, e em `decision` o cartão, que só a tela lê. `buildHistory` nunca
  convida a repetir o que já foi decidido, e a resposta que falhou depois de uma decisão continua no histórico.
- **Tela** (`decision-card.tsx`): texto puro; botões só na última mensagem, dentro do prazo e sem turno em curso; "Feito" só com `executed`.
  Se a resposta do clique traz `continues`, a tela pede a continuação e soma os blocos novos à mensagem até o servidor devolver a versão gravada. Resposta
  com decisão não oferece "Tentar de novo".
- **Sem acesso à ferramenta**, o cartão perde o resumo e o link (`cardTools`); resta que houve uma decisão, e qual. Os argumentos da
  escrita também não saem, nem para a tela nem para o modelo.

Prova: `tests/db/ai-chat-decisions.test.ts`.

## Anexos

PNG, JPEG, WebP e PDF, até 4 por mensagem, tipo conferido pela assinatura do conteúdo; limites de `MAX_UPLOAD_MB` e
`storage_mb`. São linhas de `file` com `owner_type = 'ai_message'` (sem tabela nem migration): `owner_id` é o id da
**conversa** enquanto o arquivo espera e o da **mensagem** depois do envio. Dono, organização e quem enviou saem do
servidor; o arquivo só é achado com `created_by` da própria pessoa.

- **Envio:** `POST …/threads/:id/attachments` (antes da conversa existir também vale), 40 a cada 10 min por pessoa.
  Não pede `file:upload`: basta `ai_chat:use`, com o aviso já aceito.
- **Turno:** `resolveAttachments` confere antes de tomar a conversa: id de outro dono é 404; modelo sem `image` ou
  `pdf` é `AI_ATTACHMENT_UNSUPPORTED` (409); PDF é recontado, e a soma das páginas não passa de
  `ATTACHMENT_PDF_PAGES_MAX` (**20**, `limits.ts`; `AI_ATTACHMENT_PAGES`, 400). Nada disso gasta vaga.
- **Ao modelo:** os bytes, como `data:`; o provedor não busca nada no Bizu. O custo entra por `attachments.tokens`
  (5.000 por imagem, 4.600 por página), e o reserva sem a capacidade é pulado (`tech/33-ia-modelos.md`).
- **Histórico:** o arquivo vai de novo só na pergunta atual e na anterior, a modelo capaz e se couber na fatia do
  contexto; senão vira `[anexo não reenviado: "nome" (tipo)]`.
- **Páginas:** é o total que o PDF **declara** (`/Count`), e o leitor acredita nele: um arquivo adulterado passa do
  teto. O uso real vem do provedor, e o teto do dia segue. Contar as folhas exige outro leitor de PDF (decisão pendente).
- **Contagem:** em worker, um arquivo por vez, 5 s; no máximo 16 na fila e 4 por pessoa (429 `AI_RATE_LIMITED`).
- **Saída:** com a conversa apagada, na exclusão e na poda da LGPD. Anexo sem mensagem sai depois de 24 h
  (`maintenance.prune`), mesmo com a retenção em 0. A exportação leva nome, tipo e tamanho, não os bytes.

## Rotas

| Rota | Permissão |
|---|---|
| `GET /api/ai/config`, `POST notice`, `GET threads`, `GET`, `PATCH` e `DELETE threads/:id`, `POST threads/:id/stop`, `POST chat` | `ai_chat:use` |
| `POST threads/:id/confirmations/:confirmationId/confirm` e `…/refuse` (30 por minuto por pessoa) | `ai_chat:use` |
| `POST threads/:id/attachments`, `GET threads/:id/attachments/:fileId` | `ai_chat:use` |
| `GET` e `PUT settings`, `POST settings/disable`, `GET usage`, `GET activity` | `ai_chat:manage` (reservada ao owner) |
| `GET keys`, `PUT` e `DELETE keys/:provider` | `ai_chat:manage` |

- Em `read_only`: ler, apagar conversa, parar, cancelar um pedido e desligar seguem abertos, por método e caminho exatos (`src/api/permissions.ts`).
- Ligar pede o termo vigente e `confirmIdentity`. Desligar tem rota própria, sem senha e sem depender do plano.
- `/api/me` traz `ai.chat: { enabled, manage }` com organização ativa; em personificação, `enabled` é falso.
- `GET usage` dá ao owner a contagem por pessoa, nunca o conteúdo.
- `PUT settings` com área pessoal e o interruptor desligado é `AI_SETS_NEED_PERSONAL_DATA` (400).
- Só é oferecido, e aceito, modelo de conversa que pode responder **naquela organização** (`selectableModels(tenantId)`): ligado e, com a
  chave própria ativa, mesmo sem preço (`ownKey: true`); com a da plataforma, com preço. Chave própria recusada tira os modelos do provedor.
- `keyRefused` em `config` e `settings`: o modelo padrão depende de uma chave própria recusada. A tela diz isso, e não "ainda não configurada".
- `PUT` e `DELETE keys/:provider` pedem `confirmIdentity`, fora da personificação, 5 por minuto por organização e por pessoa (a falha também conta).
  Provedor fora de `AI_PROVIDERS` é 404. `PUT` exige a feature no plano; `DELETE`, não. As duas ficam fechadas em `read_only`.
  Nenhuma resposta traz a chave: só os quatro últimos caracteres, a situação e as datas.
- O corpo de `/chat` não aceita modelo: a pessoa o troca depois da primeira mensagem (`PATCH threads/:id`).

## Assistente da administração (`/admin`)

As mesmas tabelas, motor e telas, com `scope = 'platform'` e `tenant_id` nulo. A RLS separa os dois lados e `ownedBy`
repete a condição: uma conversa nunca abre no outro (404), nem para quem é das duas áreas.

- **Quem:** só `platform_owner`, com 2FA ligado em qualquer `NODE_ENV` (`PLATFORM_2FA_REQUIRED`), fora da personificação, com o
  interruptor ligado e o termo vigente (`AI_DISABLED`). `mayUseAdminChat` é a regra, na rota, no turno e em `/api/me` (`ai.adminChat`).
- **Interruptor:** linha `ai_chat` de `platform_setting` (`{ adminEnabled, termsVersion, acceptedBy, acceptedAt }`), só por
  `platform/setting-store.ts`; valor de outro formato é desligado. `PUT settings` liga com 2FA, termo e `confirmIdentity` (5 por
  minuto) e desliga sem nada. `PATCH /api/admin/settings` não a alcança. Auditoria: `ai.terms_accepted` e `ai.platform_setting_updated`.
- **Termo e aviso próprios** (`platformTerms`, `platformNotice`, versão `plataforma-…`): aceitar o do `/app` não vale aqui.
  O termo é um modelo: **revisão jurídica pendente antes de ligar em produção**.
- **Ferramentas:** só o conjunto `plataforma`, que só lê (`37-ferramentas.md`), com `via: "assistant"`, `scope: "platform"`. As
  rotas são os `GET` de `PLATFORM_READABLE`; `requireAuth` e `requirePlatform` recusam o resto. Os clientes dos owners não são lidos.
- **Custo:** sempre a chave da plataforma, `ai_usage` sem organização (`surface = 'admin'`), sem vaga do mês. Valem o teto do dia e
  o do turno. As mensagens por minuto e os dois turnos por pessoa são somados com os do `/app`.
- **Não há** anexo, agente nem contexto de tela: o corpo é estrito (`adminChatRequestSchema`), e o que sobra é 400.
- **Autoridade:** a cada passo e ferramenta relê sessão, papel, 2FA, banimento e interruptor. Perdido o papel, a pessoa deixa de
  abrir as próprias conversas, que ficam até a retenção ou a exclusão da conta; sair de uma organização não as apaga.
- **Rotas:** `GET` e `PUT /api/admin/ai/settings`; `GET config`, `POST notice`, `threads*` e `POST chat`, com os contratos do `/app`
  (`usage: null`). Montadas antes de `src/api/admin-ai.ts`, que segue com catálogo e uso.
- **Telas:** `area.tsx` diz à interface em que lado ela está (API, cache, textos). `/admin/assistente`, o painel (`Ctrl+J`) e a aba
  "Assistente" de `/admin/ia`. Prova: `tests/db/ai-chat-admin.test.ts` e `mcp-platform.test.ts`.

## Assistente do portal (`/portal`)

As mesmas tabelas, motor e telas, com `scope = 'portal'`: o dono é a **conta do portal mais a ficha**, naquela organização. Outro
cliente, a mesma conta em outra organização e a equipe recebem 404. A equipe não lê estas conversas (QC4); o owner vê contagens.

- **Quem:** cliente `active` que passa por `requirePortalAuth` e `requirePortalTenant`, com o assistente da organização ligado **e**
  `portal_enabled`. Faltou qualquer um: 404 em tudo, e `GET /api/portal/me` traz `ai: { enabled: false }`, o que tira o menu.
- **Aviso:** `portalNotice` diz que é IA, o provedor fora do Brasil, o que ele lê e que a equipe não lê. Aprovado em 2026-12-26
  (`APPROVED = true`). Com `false`, `settings.portal` vem `null` (o cartão do owner não aparece), ligar é 409
  `AI_PORTAL_UNAVAILABLE` e o que já estivesse ligado não abre: use ao trocar o texto, até aprovar o novo. O aceite do `/app` não vale aqui.
- **Ferramentas:** só o conjunto `portal` (`37-ferramentas.md`), sobre `GET /api/portal/customer`. O principal leva a conta e a
  ficha; a rota acha a ficha pela conta e recusa se não for a mesma (401). O documento sai mascarado antes de ir ao modelo e ao banco.
- **Owner:** cartão "Portal do cliente" em `/app/configuracoes/ia`: interruptor (ligar pede a senha), instruções (4.000), modelo (só
  `portal_allowed`), mensagens por cliente por dia (1 a 200, padrão 20) e teto do mês. As instruções podem ser repetidas ao cliente.
- **Limites**, também com chave própria: um turno por vez e `AI_RATE_PER_MIN` por conta; o do dia (de Brasília; a recusa do modelo também conta) é contado em `ai_usage`
  **sob a trava do turno**, que já abre a linha (`openUsageIn`), então dois pedidos juntos não passam; o teto do mês sai de
  `claimPortalMessage`. Com a chave da plataforma, gasta também a vaga do plano. Apagar a conversa não devolve mensagem.
- **Erros:** o que é da organização com a plataforma (chave, crédito, cota, teto) vira `AI_PORTAL_UNAVAILABLE`, no pedido, no stream e
  na conversa relida (`portal/errors.ts`). O motivo fica em `ai_usage`.
- **Autoridade:** a cada passo e ferramenta relê sessão, e-mail verificado, telefone, exclusão agendada, ficha, organização e
  interruptores (`stillCustomer`). Bloqueado no meio, o turno para.
- **Não há** anexo, troca de modelo, renomear, arquivar, painel nem contexto de tela. O corpo é estrito, e o que sobra é 400.
- **Em `read_only`:** lê, para e apaga; não pergunta nem aceita o aviso. Com o portal desligado, o cliente não apaga conversa pela
  tela; a exclusão da conta, a da ficha e a poda seguem.
- **Montagem:** `portalRoutes` do módulo entra em `src/api/app.ts` **antes** de `src/api/portal.ts`, cujo limite de corpo é menor.
- **Prova:** `tests/db/ai-chat-portal.test.ts`. Spec: `spec-conversa.md`, "Portal (AC8)".

## LGPD

`src/lib/lgpd/ai-data.ts`, no **núcleo**: poda, exporta e apaga também com o módulo desligado ou sem a pasta. A conta é
anonimizada, não apagada, então o `cascade` não dispara: cada exclusão chama `eraseAiData`. Prazos em `lgpd.md`.
Valem também para as do `/admin`; quem aceitou o termo dele sai do registro com a conta.

## Interface

- `src/components/ai-chat/` é carregada sob demanda e é a única pasta que importa `@ai-sdk/react`; `src/components/ai/markdown.tsx` é o
  único que importa `react-markdown`. Os textos legais vêm pela API: a tela não importa de `src/lib/ai-chat/`.
- A caixa de texto fecha pela cota só quando o modelo que responderia usa a chave da plataforma (`closedReason`, `conversation.tsx`).
- Markdown da IA: sem HTML, sem imagem (vira texto alternativo e endereço); só link interno é clicável, o externo vira texto com o endereço e "copiar".
- O stream vive no `store.ts` e sobrevive à navegação; trocar de organização, passar do `/app` ao `/admin` ou sair o zera.

## Remover

Apague `src/lib/ai-chat/` (`npm run check:module-removal -- ai_chat`). As rotas somem e `/api/me` deixa de trazer `ai.chat` e `ai.adminChat` (e `/api/portal/me`, `ai`),
o que tira o botão e os menus. Tabelas e LGPD ficam, de propósito: há dado pessoal nelas.
