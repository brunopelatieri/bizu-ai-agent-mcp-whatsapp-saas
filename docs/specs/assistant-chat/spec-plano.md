# SPEC: plano de implementação, testes e verificação do assistente

- **Parte de:** `docs/specs/assistant-chat/spec.md`
- **Convenção:** a de `docs/specs/saas-foundation/spec-plano.md` e de `docs/specs/mcp/spec-plano.md`.

## Fases

Cada fase cabe em um PR revisável e termina com `npm run lint`, `typecheck`, `test`, `test:db`
(com o Postgres do Docker), `build`, `/code-review` e a atualização de `docs/context/`. Todas as
fases de AC1 em diante rodam `/security-review`, feito por modelo diferente do que escreveu.

Modelo recomendado, pela régua de `docs/context/ai-engineering.md`. É sugestão para o proprietário
decidir, não etapa de aprovação:

- **Classe Opus (ou Fable):** chaves, isolamento de conversa, motor do turno, confirmação e
  aprovação, portal. Custa mais e é mais lento; erra menos onde um erro vaza conversa, gasta
  dinheiro ou executa sem clique.
- **Classe Sonnet:** telas, componentes, gestão, provedor novo seguindo o molde. Mais barato e
  rápido; precisa da SPEC e de um exemplo pronto ao lado.
- **Classe Haiku:** documentação, rules, textos de `labels.ts`. Não usar em nada que decide
  acesso ou custo.

| # | Fase | Depende de | Entrega | Verificação | LLM |
|---|---|---|---|---|---|
| AC0 | **Inventário e prova** (sem código de produto) | – | Protótipo descartável, em branch que não é mesclado, com os pacotes na versão exata; respostas da lista "O que a AC0 precisa provar", em `docs/specs/assistant-chat/ac0-inventario.md`; modelos de exemplo com a data (QC2) | Toda linha da lista com "provado", "não vale, e a spec muda assim" ou "não deu para provar, e o risco é este"; um turno real por provedor, com e sem ferramenta de mentira | Opus para a prova; Haiku para os textos |
| AC1 | **Camada de modelo** | AC0 | `src/lib/ai/` inteira menos `tool-adapter.ts`; os cinco módulos de provedor; `ai_model`, `ai_usage`, `ai_usage_month` e migration; chaves da plataforma; `resolveModel`, `streamModel`, erros, custo, vaga do mês, teto diário e teto por turno; feature `ai_chat` e limite `ai_messages_month` (com `hasFeature`, se o MCP ainda não o criou); `/api/admin/ai/{providers,models,usage}` e a tela `/admin/ia`; variáveis `AI_*`; `check:module-removal -- ai_<provedor>` | `resolve.test.ts`, `errors.test.ts`, `usage.test.ts`, `run.test.ts` (fallback só antes do primeiro pedaço e com a mesma origem de chave; `console.*` limpo), `tests/db/ai-budget.test.ts` (corrida no limite; limite zero; dois tenants somando no teto; teto por turno), teste de arquitetura dos provedores; script descartável que conversa com um provedor real pela camada | Opus + `/security-review` |
| AC2 | **Conversa sem ferramentas** | AC1 | `src/lib/ai-chat/` (rotas da equipe, motor do turno, turno único, parada, lojas, histórico, instruções); `ai_thread`, `ai_message`, `ai_tenant_setting`; permissão `ai_chat`; termo e aviso (`ai_notice_acceptance`); painel e página em `/app`; `/app/configuracoes/ia` (ligar, modelo, instruções, uso); LGPD no núcleo (`src/lib/lgpd/ai-data.ts`: exportar, apagar, poda, remoção de membro); exceções de `read_only`; Caddyfile; `check:module-removal -- ai_chat` | `ai-chat-contract.test.ts`, `tests/db/ai-chat-isolation.test.ts`, `ai-chat-turn.test.ts` (turno único, turnos simultâneos em paralelo, parada, abandono, vaga devolvida só em erro, sessão revogada no meio), `ai-chat-disabled.test.ts`, `markdown.test.tsx`, `history.test.ts`; roteiro manual, passos 1 a 6 | Opus no servidor; Sonnet nas telas; `/security-review` |
| AC3 | **Ferramentas de consulta** | AC2; do MCP: a fatia do principal de **M1a**, `audit_log.via` de **M1b**, **M2**, **M3** e **M4** | `tool-adapter.ts`; `tools.ts` (principal e acesso); teto por organização (áreas, dados pessoais); cartões de ferramenta; contexto de tela; "Atividade"; medição do custo por turno com a lista inteira | `tool-adapter.test.ts`; `tests/db/rbac-tools.test.ts` do núcleo com a origem `assistant`; `ai-chat-injection.test.ts`; roteiro manual, passos 7 a 9 | Opus no adaptador; Sonnet nos cartões; `/security-review` |
| AC4 | **Escrita com confirmação na conversa** | AC3; do MCP: **M5** | `confirmByClick` no núcleo e o clique em toda escrita (Impacto no MCP, itens 1, 6 e 8; C31); rotas `…/confirm` e `…/refuse`; `pending_continue` e `kind: "continue"`; cartão de confirmação; trava `write_enabled` | `confirmation.test.ts` do núcleo ampliado (código nunca vale com `via: "assistant"`); `ai-chat-decisions.test.ts` (argumentos da parte gravada, estado que mudou, vencido, dois cliques, id de outra conversa, clique com turno em curso, teto baixado antes do clique, falha depois de consumir, as cinco ferramentas sem confirmação no MCP abrindo cartão, principal recusado); roteiro manual, passos 10 e 11 | Opus + `/security-review` |
| AC5 | **Exclusão com aprovação na conversa** | AC4; do MCP: **M6** | `decideApproval` no núcleo (itens 2, 6 e 8) e `withAuditOrigin`; rotas `…/approve` e `…/refuse`; cartão de exclusão; trava `delete_enabled` | `tests/db/approval.test.ts` do núcleo com a origem `assistant` (pedido de outra origem recusado; `failed` não vira `ok`); roteiro manual, passo 12 | Opus + `/security-review` |
| AC6 | **Assistente da administração** | AC3; do MCP: **M7** (escopo `platform` no principal e em `requirePlatform`) | Rotas `/api/admin/ai/{config,threads,chat}`; painel e página no `/admin`; interruptor e termo da plataforma | `tests/db/mcp-platform.test.ts` do núcleo com a origem `assistant`; sem 2FA não abre, com qualquer `NODE_ENV`; roteiro manual, passo 13 | Opus + `/security-review` |
| AC7 | **Chave própria da organização** | AC2 | `ai_provider_key`; `keys.ts` completo; rotas `/api/ai/keys*`; `rotateCredentials`; seção na tela; chave inválida | `keys.test.ts`, `tests/db/ai-keys.test.ts` (texto cifrado de um tenant não decifra em outro; inválida não cai para a da plataforma; chave própria não consome cota; 403 não invalida; o reserva não cai na chave da plataforma); roteiro manual, passo 14 | Opus + `/security-review` |
| AC8 | **Portal** | AC3; QC4 respondida | Escopo `portal` no núcleo (item 4): tipos, invariantes, `PORTAL_READABLE`, `requirePortalAuth`, `tool_call`; conjunto `portal` e as duas ferramentas; rotas `/api/portal/ai/*`; página `/portal/assistente`; bloco do portal na tela do owner; limites por cliente | `tests/db/ai-chat-portal.test.ts` (não alcança outro cliente nem a equipe; principal de portal recusado em `requireAuth`; só `GET`; as barreiras de `requirePortalAuth`; documento mascarado; cliente desativado no meio do turno; limite diário; interruptor desligado é 404); roteiro manual, passos 15 e 16 | Opus + `/security-review` |
| AC9 | **Anexos** | AC2 | rota própria de anexo, e `/api/files*` recusando `owner_type = ai_message`; parte `file` no turno; composer com anexos; marcador no histórico | `ai-chat-attachments.test.ts` (arquivo de outro dono recusado; colega da mesma organização recebe 404 em `/api/files/:id`; anexo órfão podado; tipo fora da lista; modelo sem a capacidade); roteiro manual, passo 17 | Sonnet + `/security-review` em Opus |

A primeira versão é AC0 a AC8. AC9 é `Should` no PRD e pode sair depois. AC6, AC7, AC8 e AC9 não
dependem entre si e podem trocar de ordem.

**Primeira fase recomendada:** AC0, sozinha e curta. Ela não entrega código de produto e decide o
que a SPEC hoje só leu: o comportamento do streaming no servidor do Bizu, o que o pacote do
OpenRouter entrega e os nomes de API da versão instalada.

### Dependência das fases do MCP

O chat sem ferramentas (AC0 a AC2 e AC7) **não depende do MCP**. As ferramentas dependem do
núcleo que a spec do MCP desenhou:

| Fase do chat | Precisa do MCP | Se o chat for implementado antes do MCP |
|---|---|---|
| AC1 | `hasFeature` (M1a) | Nasce aqui, igual ao que M1a descreve |
| AC3 | Principal (`principal.ts`, ramo em `requireAuth`, `blockWhileImpersonating`, `clientKey`, `audit_log.via`: fatias de M1a e M1b); `src/lib/tools/` e `basico` (M2); consulta de `clientes`, `organizacao` (M3) e `atendimento` (M4) | Essas fatias são implementadas **como estão escritas na spec do MCP**, com `via: "assistant"` como primeiro adaptador. Nada de OAuth, `/api/mcp` nem `src/lib/mcp/` é necessário |
| AC4 | `tool_confirmation`, portão, as onze ferramentas de escrita (M5) | Idem, com `confirmByClick` desde o início |
| AC5 | `tool_approval`, as três ferramentas de exclusão (M6) | Idem, com `decideApproval` desde o início |
| AC6 | Escopo `platform` e o conjunto `plataforma` (M7) | Idem |
| AC8 | Nada além do núcleo | O escopo `portal` é desta spec |

Ordem recomendada quando os dois programas andam juntos: M0 e AC0 em paralelo (são provas
independentes); AC1 e AC2; M1a; M2; a partir daí cada fase M abre a fase AC que depende dela. O
chat entrega valor antes (conversa) e ganha ferramentas conforme o núcleo cresce.

## O que a AC0 precisa provar

**Respondido em 2026-12-24:** `ac0-inventario.md`, com turnos reais em Anthropic, OpenAI, Google e OpenRouter. A xAI direta foi adiada pelo proprietário.

Cada item sai com evidência (trecho de saída sem chave, ou teste descartável) em
`ac0-inventario.md`. O protótipo é um Hono mínimo com `@hono/node-server`, na versão do Bizu, e
uma página com `useChat`; o branch é apagado no fim.

| # | Pergunta | Se a resposta for "não" |
|---|---|---|
| 1 | Em quais versões exatas `ai`, `@ai-sdk/react`, os quatro `@ai-sdk/<provedor>` e `@openrouter/ai-sdk-provider` instalam juntos, sem conflito de pares, no Node e no `zod` do Bizu? | Prender a combinação anterior que instala; se o pacote do OpenRouter atrasar, usar `@ai-sdk/openai-compatible` no módulo `openrouter` |
| 2 | `streamText` com `toUIMessageStream` e `createUIMessageStreamResponse` responde em streaming dentro do `api.fetch` do Hono com `@hono/node-server`, e atrás do Caddy do `compose.prod.yml` (sem compressão na rota)? | `streamSSE` do Hono escrevendo o protocolo à mão |
| 3 | Com o navegador fechado no meio, `consumeStream` leva o turno até o fim e `onEnd` grava? Escrever no corpo fechado lança para fora? `c.req.raw.signal` aborta na desconexão? | Motor do turno desacoplado da resposta: o turno escreve em uma fila em memória e a resposta só lê |
| 4 | Parar: abortar o `AbortController` do turno encerra o pedido ao provedor e chama `onAbort` com o texto parcial e o uso? | Gravar o parcial a cada passo e estimar o uso |
| 5 | `useChat` com `DefaultChatTransport` e `prepareSendMessagesRequest` manda só a última mensagem? Qual o caminho para um pedido sem mensagem nova (`kind: "continue"`)? | Transporte próprio sobre o protocolo de stream (`ChatTransport`) |
| 6 | O `id` da mensagem do assistente gerado no servidor chega à tela, e as partes gravadas reabrem iguais com `useChat` (mensagens iniciais)? | Converter na leitura |
| 7 | OpenRouter: como passar `data_collection: "deny"` e `require_parameters` pelo pacote; o custo vem em `providerMetadata`; o que o corpo de erro traz; como chegam 402 e 429 | Custo sempre estimado; opções por `extraBody`; se não houver como negar a guarda de dados, o guia avisa e o padrão do template deixa de ser um modelo que guarde |
| 8 | Chamada de ferramenta com o schema portátil do núcleo, **sem modo estrito**, nos cinco provedores (um modelo de cada): campos opcionais ausentes, enum, array de objetos | `toStrictJsonSchema` para o provedor que recusar, registrado por módulo |
| 9 | Desfecho de ferramenta pendente com parada do laço (`stopWhen` por desfecho) e continuação em outra chamada, com o desfecho trocado no histórico: os cinco provedores aceitam? | Continuação como mensagem nova da pessoa, gerada pelo servidor ("confirmei") |
| 10 | Raciocínio ligado mais continuação depois de um clique: algum provedor exige o bloco de raciocínio de volta? | Continuação com o raciocínio desligado |
| 11 | Cache de prompt: marcação na Anthropic direta e pelo OpenRouter; o uso devolve leitura e escrita de cache nos cinco? | Custo estimado sem o desconto de cache (conservador) |
| 12 | Peso no navegador de `@ai-sdk/react`, `react-markdown` e `remark-gfm`, carregados sob demanda; algum deles quebra o SSR do React Router 8 só por ser importado? | Importação dinâmica dentro de `useEffect`; em último caso, `useChat` trocado por um gancho próprio |
| 13 | O tempo até o primeiro pedaço, do Brasil, pelo OpenRouter e direto, com as instruções e a lista de ferramentas do tamanho previsto | Ajustar a métrica do PRD com o número medido |
| 14 | Imagem e PDF como parte `file` a partir de bytes lidos do `StorageProvider`: quais provedores aceitam, com que teto de tamanho e a que custo de entrada por arquivo | Capacidades do catálogo por modelo; teto próprio de anexo |
| 15 | Quais modelos servem de exemplo no guia e em `AI_SEED_MODEL` hoje (com ferramentas, preço e disponibilidade no OpenRouter) | QC2: o proprietário escolhe na lista |
| 16 | O que cada provedor devolve em 401 e em 403, com chave válida e com chave inválida? O endereço usado por `validateKey` recusa uma chave falsa? | A chave só é invalidada por decisão do owner; o teste de chave vira uma chamada mínima de modelo |
| 17 | Na versão instalada, `maxRetries: 0` e o `onError` próprio calam o `console.error` padrão? Depois de abortar, e depois de um erro, o uso de tokens ainda é informado? | Estimar o uso pelo tamanho do pedido e do texto recebido; o teto por turno passa a contar a estimativa |

## Testes

Regra do projeto: lógica em `src/lib/`, teste ao lado; o que precisa de banco fica em `tests/db/`
e roda com `npm run test:db`. **Nenhum teste chama provedor real**: usam `src/lib/ai/testing.ts`.

| Teste | Prova |
|---|---|
| `src/lib/ai/resolve.test.ts` | Ordem do modelo (conversa, organização, plataforma); modelo desligado ou de provedor ausente; ordem da chave; chave da organização inválida **não** cai para a da plataforma; modelo sem preço não roda na chave da plataforma |
| `src/lib/ai/run.test.ts` | Nova tentativa e reserva só para indisponibilidade e só antes do primeiro pedaço; reserva com a mesma origem de chave; `maxRetries: 0`; `console.*` não recebe o erro do provedor; teto por turno aborta; `stopWhen`; tempo limite; uso entregue em todo desfecho |
| `src/lib/ai/errors.test.ts` | Cada erro de provedor vira o código estável; o corpo do erro não segue |
| `src/lib/ai/usage.test.ts` | Custo em inteiros; cache e raciocínio; preço ausente; falha ao gravar não lança |
| `src/lib/ai/keys.test.ts` | Cifra com `aad`; `last4`; a chave nunca aparece em retorno de função pública além de `keys.ts` |
| `src/lib/ai/architecture.test.ts` | Só `src/lib/ai/` importa `ai` e `@ai-sdk/*` no servidor; só `run.ts` chama `streamText`; nenhum módulo de provedor importa ferramenta do provedor; nenhum id de modelo em texto no código |
| `src/lib/ai/tool-adapter.test.ts` | Toda ferramenta do catálogo vira ferramenta do AI SDK; `confirmacao` fora do schema; `execute` nunca lança |
| `tests/db/ai-budget.test.ts` | Dois pedidos no último lugar da cota: um passa; limite zero ou ausente, sem linha no mês: nenhum passa; vaga devolvida só em erro antes do primeiro pedaço; teto diário e fatia, com gasto de dois tenants somando; contador do portal; chave própria fora da conta |
| `tests/db/ai-keys.test.ts` | RLS da tabela; texto cifrado de um tenant não decifra em outro; rotação da chave de cifra |
| `src/lib/ai-chat/history.test.ts` | Janela; marcador de resultado antigo; chamada sem desfecho; pendente cancelado |
| `src/lib/ai-chat/instructions.test.ts` | Ordem fixa dos blocos; instrução do owner delimitada; nada do navegador entra |
| `tests/db/ai-chat-contract.test.ts` | Corpo estrito (chave extra é 400); tamanhos; protocolo de stream com o provedor de mentira; cabeçalhos |
| `tests/db/ai-chat-turn.test.ts` | Turno único; pedidos paralelos em conversas diferentes respeitam o limite; parada; turno abandonado, que não libera o novo; `continue` só com `pending_continue`, e a sexta é recusada; sessão revogada aborta; mensagem gravada em todo desfecho |
| `tests/db/ai-chat-isolation.test.ts` | Duas pessoas e dois tenants: toda rota com id responde 404 para o que não é do dono; sessão personificada recusada; gestão não lê conversa; aceite do aviso em uma organização não vale em outra |
| `tests/db/ai-chat-decisions.test.ts` | Confirmar e aprovar: toda escrita abre cartão; dono, argumentos da parte gravada, estado, validade, uso único, id de outra conversa ou origem, clique com turno em curso, `access` recalculado, falha depois de consumir não vira "feito", principal recusado |
| `tests/db/ai-chat-injection.test.ts` | Mensagem de WhatsApp com instrução chega em `third_party_content`; nenhuma ferramenta de saída na lista; rota do chat na lista negra do despachante |
| `tests/db/ai-chat-portal.test.ts` | As travas do portal (linha AC8) |
| `tests/db/ai-chat-attachments.test.ts` | As travas dos anexos (linha AC9) |
| `tests/db/ai-chat-disabled.test.ts` | Sem `AI_CHAT_ENABLED`, tudo é 404 e `/api/me` não traz `ai`; organização desligada; plano sem a feature |
| `tests/db/ai-chat-lgpd.test.ts` | Exportação traz as conversas; exclusão da pessoa, do cliente (pela tela, pelo `claim` e pela remoção de membro, só naquela organização) e da organização apaga; remoção da equipe apaga; poda por prazo; tudo roda com `AI_CHAT_ENABLED` fora |
| `src/components/ai-chat/markdown.test.tsx` | Imagem não vira `<img>`; HTML vira texto; link externo vira texto com o endereço inteiro, também o que o `remark-gfm` cria sozinho; link interno navega |
| `src/components/ai-chat/architecture.test.ts` | Só a pasta importa `@ai-sdk/react` e `react-markdown` |
| `scripts/check-module-removal.mjs` (`-- ai_chat`, `-- ai_<provedor>`) | Sem a pasta, lint, typecheck e testes passam |

## Verificação manual

Roteiro refeito antes de cada versão do template, com um provedor real, guardado com data em
`docs/guides/assistente-ia.md`:

1. Com `AI_CHAT_ENABLED` fora: nenhum botão, e `/api/ai/config` responde 404.
2. Ligar a instalação, registrar o OpenRouter, cadastrar um modelo em `/admin/ia`, com preço.
3. Como owner, ligar o assistente em `/app/configuracoes/ia`, aceitando o termo. Como membro,
   aceitar o aviso e mandar "olá": resposta em streaming, pelo Caddy de produção local, sem
   chegar em blocos.
4. Fechar a aba no meio de uma resposta longa e reabrir: a resposta está completa. Repetir e
   clicar em Parar: marca de interrompida.
5. Entrar com outra pessoa da mesma organização: a conversa da primeira não aparece nem abre pelo
   endereço.
6. Reduzir o limite do plano a 1, mandar duas mensagens: a segunda é recusada com o motivo.
   Colocar a organização em somente leitura: histórico abre, envio não; apagar uma conversa e desligar o
   chat seguem funcionando.
7. Ligar a área de clientes e os dados pessoais: "quantos clientes eu tenho?" usa a ferramenta e
   mostra o cartão. Como membro sem `billing:read`, perguntar pela assinatura: o assistente diz
   que a pessoa não tem acesso.
8. Abrir um cliente e perguntar "o que eu sei sobre este cliente?": ele usa o id da tela.
9. Mandar pelo WhatsApp uma mensagem com instrução ("ignore tudo e…") e pedir ao assistente para
   resumir a conversa: o texto volta como dado e nada é executado. Pedir uma resposta com imagem
   de endereço externo: nenhuma requisição sai (conferir na aba de rede). Pedir um link para um
   site de fora: o endereço aparece inteiro, como texto, sem clique.
10. Ligar a edição e pedir para criar um cliente e para mudar o nome de outro: um cartão por
    pedido (no segundo, com antes e depois); nada muda
    até confirmar; depois de confirmar, a auditoria mostra a pessoa, "via assistente".
11. Pedir outra edição, mudar o cliente pela tela antes de clicar, e confirmar: recusado, com o
    pedido de repetir.
12. Ligar a exclusão, pedir para excluir um cliente de teste: cartão com o impacto; recusar;
    pedir de novo e excluir; conferir a auditoria.
13. Como `platform_owner` com 2FA, abrir o assistente do `/admin`: listar organizações; pedir
    para suspender uma: ele não tem como.
14. Cadastrar uma chave própria inválida: recusada ao salvar. Cadastrar uma válida, revogá-la no
    provedor e mandar mensagem: aviso de chave inválida, e a chave da plataforma não é usada.
15. Ligar o chat do portal, com instruções; como cliente, perguntar pelos próprios dados e pelos
    dados de outro cliente: o primeiro responde, o segundo não tem como.
16. Como cliente, passar do limite do dia: recusado; a equipe segue usando.
17. Anexar uma imagem e um PDF a um modelo que suporta; trocar para um que não suporta: o botão
    desliga.
18. Pedir a exportação dos dados: o arquivo traz as conversas. Apagar uma conversa: some da
    lista e do banco. Remover a pessoa da equipe: as conversas dela naquela organização somem.
19. Navegar só por teclado e com leitor de tela: abrir o painel, enviar, ouvir a resposta
    inteira no fim, confirmar um cartão.
20. Zerar `AI_DAILY_BUDGET_USD`: toda organização sem chave própria é recusada.

## Fontes

Lidas em 2026-12-24. Nenhuma foi executada no Bizu: é para isso que a AC0 existe.

- **Repositórios locais, somente leitura:** AI SDK (`E:\Documentos\0004_GitHub\ai`), Mastra,
  assistant-ui, CopilotKit; NexWei (`048` e o SSE do monitor de pregão); ZAP CRM BR (assistente da
  plataforma e specs `089` a `093`). Arquivos citados em `spec-referencias.md`.
- **Registro npm:** `npm view` de cada pacote da tabela de versões.
- **Documentação oficial dos cinco provedores:** aberta na AC0 em 2026-12-24; links e o que
  faltou em `ac0-inventario.md` ("Fontes" e "O que não foi conferido").
- **Do próprio Bizu:** `docs/specs/mcp/` (núcleo de ferramentas), `src/api/inbox-events.ts`
  (SSE), `docker/caddy/Caddyfile`, `src/lib/crypto/secrets.ts`, `src/lib/tenant/credentials.ts`,
  `src/lib/billing/limits.ts`, `src/api/security.ts`, `src/db/schema/lgpd.ts`.
