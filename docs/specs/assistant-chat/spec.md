# SPEC: Assistente de chat nativo (AI Agent Assistant Chat)

- **Status:** aguardando aprovação. Decisões do proprietário de 2026-12-24 aplicadas (PC1 a PC8 do
  PRD). O que depende de prova na versão instalada está marcado **(AC0)** e listado em
  `spec-plano.md`. Nenhum código foi escrito
- **PRD:** `docs/specs/assistant-chat/prd.md`
- **Depende de:** `docs/specs/mcp/` (núcleo de ferramentas). Esta spec **altera** aquela em cinco
  pontos, listados em "Impacto no MCP", editados no mesmo commit
- **Contexto carregado:** `core.md`, `ai-engineering.md`, `status.md`, `tech/06-hono-api.md`,
  `tech/07-banco-drizzle.md`, `tech/08-auth.md`, `tech/11-dashboard.md`, `tech/21-tenant-rbac.md`,
  `tech/23-billing-planos.md`, `tech/25-portal-clientes.md`, `tech/26-seguranca.md`,
  `tech/27-lgpd-arquivos.md`, `lgpd.md`
- **Referências estudadas (somente leitura):** AI SDK (Vercel), Mastra, assistant-ui, CopilotKit,
  NexWei e ZAP CRM BR. Comparação, licenças e o que se aproveita: `spec-referencias.md`

> Este arquivo é o índice. Abra só a parte da fase em que está trabalhando.

| Arquivo | Conteúdo | Fases |
|---|---|---|
| `spec.md` | Onde entra, arquitetura, módulo e pontos de contato, variáveis, decisões, impacto no MCP, costuras para o item 3, contexto | todas |
| `spec-modelo.md` | Camada de modelo (`src/lib/ai/`): provedores, catálogo de modelos, chaves, falha de provedor, medição de uso, custo, plano e limites | AC0, AC1, AC7 |
| `spec-conversa.md` | O turno, streaming, cancelamento, persistência, ferramentas, confirmação e aprovação na conversa, rotas e contratos | AC2 a AC6, AC8, AC9 |
| `spec-interface.md` | Telas, componentes, estados, markdown, acessibilidade, tema, textos | AC2 em diante |
| `spec-seguranca.md` | Ameaças, injeção de prompt, isolamento, limites, auditoria, LGPD, CSP, falha fechada | todas |
| `spec-referencias.md` | O que cada referência resolve, o que custa adotar, licenças e atribuição | AC0 |
| `spec-plano.md` | Fases AC0 a AC9 com modelo recomendado, o que a AC0 precisa provar, dependência das fases do MCP, testes, roteiro manual, fontes | todas |

## Onde entra

- [ ] Pública com SSR
- [x] API Hono: `/api/ai/*` (equipe), `/api/admin/ai/*` (plataforma) e `/api/portal/ai/*`
      (clientes). Streaming em `POST …/chat`
- [ ] Auth standalone
- [x] `/app`: painel lateral em todo o `AppLayout`, página `/app/assistente` e a gestão em
      `/app/configuracoes/ia`
- [x] `/admin`: painel lateral no `AdminLayout`, página `/admin/assistente` (só consulta) e a
      gestão em `/admin/ia` (provedores, modelos, uso e custo)
- [x] `/portal`: página `/portal/assistente`, atrás do interruptor do owner (PC1, PC5)

Tudo client-only, sem `loader`: TanStack Query e `apiFetch`, como as demais áreas autenticadas.

## Arquitetura

```text
Navegador ................ src/components/ai-chat/     (useChat do AI SDK + componentes do projeto)
  |  POST /api/ai/chat  { threadId, kind, message }    só a mensagem nova; cookie de sessão
  v
rota do chat ............. src/lib/ai-chat/routes/     requireAuth -> requireTenant -> requirePermission("ai_chat:use")
  |  limites, vaga do mês, turno único por conversa
  v
motor do turno ........... src/lib/ai-chat/turn.ts     histórico lido do banco; instruções montadas no servidor
  |                                          \
  v                                           v
camada de modelo ......... src/lib/ai/        adaptador de ferramentas ... src/lib/ai-chat/tools.ts
  |  modelo + chave + opções do provedor       |  principal { via: "assistant", viaId: conversa }
  |  streamText (AI SDK) -> SSE                v
  v                                           runTool .................. src/lib/tools/  (núcleo, da spec do MCP)
provedor (OpenRouter, Anthropic,               |  despachante -> rota existente da API, em processo
OpenAI, xAI, Google)                           v
                                              requireAuth -> requireTenant -> requirePermission -> serviço -> withTenant + RLS
```

Quatro ideias sustentam o desenho:

1. **O chat não tem regra de permissão nem registro de ferramentas próprios.** Ele é mais um
   adaptador do `runTool` (`via: "assistant"`), como o servidor MCP. O que a pessoa não pode na
   tela, o assistente não faz nem vê (MCP D6, D21).
2. **O servidor é dono da conversa.** O navegador manda só a mensagem nova. Histórico, instruções,
   lista de ferramentas, modelo e chave são decididos no servidor, a cada turno. O que o cliente
   mandar a mais é ignorado.
3. **Quem confirma é um clique, não o modelo.** A confirmação de edição e a aprovação de exclusão
   são botões dentro da conversa, com a sessão de cookie da pessoa. O modelo nunca recebe código
   nem tem campo para preencher (C14, C15).
4. **A camada de modelo é separada do chat.** `src/lib/ai/` resolve provedor, modelo, chave, falha
   e medição de uso para qualquer recurso de IA. O chat é o primeiro consumidor; o item 3
   (agentes) é o segundo, sem mudar contrato.

## Módulo e pontos de contato

| Pasta | O que é | Sai? |
|---|---|---|
| `src/lib/ai/` | **Camada de modelo**: registro de provedores, catálogo, chaves, `streamModel`, erros, medição de uso e orçamento. Único lugar que importa `ai` e os pacotes `@ai-sdk/*` do servidor | Fica: o item 3 a usa. Sai junto com o chat se o projeto não quiser IA nenhuma |
| `src/lib/ai/providers/<id>/` | **Um provedor por pasta** (`openrouter`, `anthropic`, `openai`, `xai`, `google`), registrado por `AI_PROVIDERS` | Sai apagando a pasta e tirando o id de `AI_PROVIDERS` (como `PAYMENT_PROVIDERS`) |
| `src/lib/ai-chat/` | **Módulo do chat**, opcional: rotas, motor do turno, lojas de `ai_thread` e `ai_message`, adaptador de ferramentas, instruções, LGPD | Sai apagando a pasta e deixando `AI_CHAT_ENABLED` fora do ambiente |
| `src/components/ai-chat/` | Interface. Único lugar que importa `@ai-sdk/react`, `react-markdown` e `remark-gfm`, carregado sob demanda (`React.lazy`) | Fica inerte sem o módulo (ver C22) |

Registro, como nos outros módulos: `src/lib/ai/registry.ts` descobre `./providers/*/index.ts` e o
núcleo descobre `src/lib/ai-chat/index.ts` (`import.meta.glob`, com o desvio de `readdir` para o
`tsx`). O `index.ts` do chat exporta `default: AiChatModule`:

```ts
export type AiChatModule = {
  /** Depois do `csrfGuard`: `/api/ai/*`, `/api/admin/ai/*` e `/api/portal/ai/*`. */
  appRoutes: Hono;
  /** O que `/api/me` e `/api/portal/me` publicam para a tela decidir se mostra o botão. */
  meInfo(scope: "tenant" | "platform" | "portal", ctx: MeContext): Promise<AiChatInfo | null>;
  /** Ganchos de LGPD e de manutenção (`spec-seguranca.md`). */
  exportFor(person: PersonRef): Promise<ExportFile[]>;
  eraseFor(target: { userId?: string; portalUserId?: string; tenantId?: string }): Promise<void>;
  prune(now: Date): Promise<void>;
};
```

**O que fica no núcleo, inerte sem o módulo** (lista fechada; `check:module-removal -- ai_chat` e
`-- ai_<provedor>` provam que lint, typecheck e testes passam sem a pasta):

| Ponto | Arquivo | O que muda |
|---|---|---|
| Núcleo de ferramentas | `src/lib/tools/` | Os cinco ajustes de "Impacto no MCP". O chat não acrescenta arquivo ali, só usa |
| Principal | `src/lib/auth/principal.ts`, `src/api/auth.ts`, `src/api/portal-auth.ts` | O que a spec do MCP já define; o chat acrescenta o ramo do principal de portal em `requirePortalAuth` (AC8) |
| Feature e limite de plano | `src/lib/billing/features.ts`, `limits.ts`, `src/db/seed.ts` | Feature `ai_chat`; métrica `ai_messages_month` (contador próprio, `spec-modelo.md`) |
| Descoberta | `src/api/app.ts` | Uma montagem, depois do `csrfGuard` |
| `/api/me`, `/api/portal/me` | `src/api/me.ts`, `src/api/portal.ts` | Campo `ai`, preenchido por `meInfo`; ausente sem o módulo |
| Schema | `src/db/schema/ai.ts` | Tabelas `ai_*` (existem sempre: migration é histórico) |
| Ambiente | `src/lib/env.ts`, `.env.example` | Variáveis `AI_*` |
| Permissões | `src/lib/auth/permissions.ts` | Recurso `ai_chat: ["use", "manage"]` |
| Credenciais | `src/lib/tenant/credentials.ts` (`rotateCredentials`) | Inclui `ai_provider_key` na rotação da chave de cifra |
| Telas | `src/routes.ts`, `src/routes/{app,admin,portal}/`, layouts | Páginas e o botão do assistente, carregados sob demanda; somem quando `/api/me` não traz `ai` |
| Menus | `src/lib/constants/{app,admin,portal}-nav.ts` | Item "Assistente" e "IA", condicionados ao campo `ai` |
| Consentimento | `src/db/schema/lgpd.ts` | Tipo `ai_notice` em `consentKinds` (migration) |
| Ganchos | `src/lib/lgpd/`, `maintenance.prune`, exclusão de organização | Chamam `exportFor`, `eraseFor` e `prune` pelo módulo descoberto |
| Proxy | `docker/caddy/Caddyfile` | As três rotas `…/chat` entram em `@compressible not path` |
| Script | `scripts/check-module-removal.mjs` | Entradas `ai_chat` e `ai_<provedor>` |

## Variáveis de ambiente

Todas em `src/lib/env.ts` e `.env.example`, com comentário. As cinco chaves são **segredo**; as
demais não. Nenhuma é obrigatória. Valor inválido derruba a subida.

| Variável | Padrão | Significado |
|---|---|---|
| `AI_CHAT_ENABLED` | `false` | Só o texto `true` liga. Desligado: toda rota do módulo responde 404 e `/api/me` não traz `ai` |
| `AI_PROVIDERS` | vazio | Ids dos provedores registrados, separados por vírgula (`openrouter,anthropic`). Vazio: nenhum modelo roda |
| `AI_OPENROUTER_API_KEY`, `AI_ANTHROPIC_API_KEY`, `AI_OPENAI_API_KEY`, `AI_XAI_API_KEY`, `AI_GOOGLE_API_KEY` | vazio | Chave da plataforma de cada provedor. Nome com prefixo `AI_` de propósito: o SDK lê sozinho `OPENAI_API_KEY` e parecidas, e o Bizu sempre passa a chave de forma explícita (C5) |
| `AI_SEED_MODEL` | vazio | Só para o seed de desenvolvimento: `provedor:id-do-modelo` cadastrado como padrão se o catálogo estiver vazio |
| `AI_DAILY_BUDGET_USD` | `5` | Teto diário (dia UTC) de gasto com as chaves **da plataforma**, somando todas as organizações. `0` desliga o uso da chave da plataforma |
| `AI_TENANT_DAILY_SHARE_PCT` | `25` | Fatia máxima do teto diário que uma organização consome (1 a 100) |
| `AI_RATE_PER_MIN` | `10` | Mensagens por pessoa por minuto |
| `AI_MAX_STEPS` | `8` | Passos do modelo por mensagem (cada chamada de ferramenta abre um passo) |
| `AI_MAX_OUTPUT_TOKENS` | `4096` | Teto de saída por passo |
| `AI_MAX_INPUT_CHARS` | `8000` | Tamanho da mensagem da pessoa |
| `AI_TURN_TIMEOUT_S` | `120` | Duração máxima de um turno |
| `AI_THREAD_RETENTION_DAYS` | `180` | Conversa sem mensagem nova há mais que isso é apagada (PC8). `0` desliga a poda |
| `AI_USAGE_RETENTION_DAYS` | `400` | Vida das linhas de `ai_usage` (sem conteúdo) |
| `TOOL_CONFIRMATION_TTL_MIN`, `TOOL_APPROVAL_TTL_MIN`, `TOOL_CALL_RETENTION_DAYS` | `5`, `15`, `90` | Do núcleo de ferramentas. Eram `MCP_*` na spec do MCP e foram renomeadas (Impacto no MCP, item 3) |

Constantes de código, não de ambiente (`src/lib/ai-chat/limits.ts`): corpo do pedido de 64 KB;
2 turnos simultâneos por pessoa; 16 chamadas de ferramenta por turno; 20 escritas por minuto por
pessoa; janela de histórico de 40 mensagens; 500 mensagens por conversa.

## Decisões

`MCP Dn` cita a decisão da spec do MCP. `PCn` cita a decisão do proprietário no PRD.

| # | Decisão | Motivo | Alternativa descartada |
|---|---|---|---|
| C1 | **AI SDK 7 direto no Hono**; persistência e interface próprias. Mastra, assistant-ui e CopilotKit não entram como dependência | O AI SDK cobre os cinco provedores, o streaming e o laço de ferramentas sem trazer persistência, autenticação ou telemetria que briguem com Drizzle, RLS e o núcleo de ferramentas. Detalhe em `spec-referencias.md` | Mastra (memória sem `tenant_id` nem RLS, DDL próprio, telemetria, pastas `ee/`); CopilotKit (conversas persistidas pedem licença; segundo protocolo; aprovação confia no cliente); assistant-ui como base (persistência escrita pelo cliente, `radix-ui`, 0.x) |
| C2 | Dois nomes de pasta: `src/lib/ai/` (camada de modelo) e `src/lib/ai-chat/` (o chat). Rotas `/api/ai/*`, tabelas `ai_*`, variáveis `AI_*`, permissão `ai_chat` | "assistant" já é do MCP: rotas `/api/assistants/*`, permissão `assistant`, `src/components/assistants/` | `src/lib/assistant/` (colide); tudo em uma pasta (o item 3 herdaria o chat) |
| C3 | Na interface o chat se chama **"Assistente"** | É o nome que a pessoa espera. A colisão com a tela "Assistentes" do MCP é a pergunta QC1 | "Chat de IA", "Copiloto" |
| C4 | Referência de modelo é `provedor:id`, guardada como texto; o catálogo é a tabela `ai_model`, editada em `/admin/ia`. **Nenhum id de modelo no código** | Modelos mudam todo mês; trocar não pode exigir deploy | Lista fixa no código; id de modelo em variável de ambiente |
| C5 | O AI SDK recebe sempre uma **instância** de modelo criada com `apiKey` explícita. Nunca uma string | String solta vai para o Vercel AI Gateway; chave implícita seria lida do ambiente pelo SDK | `createProviderRegistry` com strings |
| C6 | Ordem da chave: a da organização para aquele provedor; se não houver, a da plataforma; se não houver, falha `AI_NO_KEY`. **Chave da organização inválida nunca cai para a da plataforma** | Cair em silêncio cobra da plataforma o que a organização decidiu pagar, e esconde a chave quebrada (PC2) | Tentar a outra chave em erro 401 |
| C7 | A organização nunca informa endereço (`baseURL`) de provedor | SSRF, e chave enviada a servidor de terceiros | Provedor "compatível com OpenAI" configurável pelo owner |
| C8 | Falha de provedor: uma nova tentativa e, depois, o modelo reserva do catálogo, **só** para indisponibilidade (5xx, 429, tempo esgotado) e **só** antes do primeiro pedaço da resposta | Depois que algo saiu ou uma ferramenta rodou, repetir duplica texto e efeito. 400, 401, 402 e 403 não melhoram trocando de modelo | Fallback genérico (o AI SDK não tem); cadeia de vários modelos |
| C9 | Ferramenta executada pelo provedor (busca na web, execução de código, leitura de URL) nunca é ligada | É porta de saída que o Bizu não controla nem audita (PC4, MCP D11) | Ligar por modelo |
| C10 | Limite do plano em **mensagens por mês** (`ai_messages_month`), com a vaga reivindicada no banco **antes** da chamada; chave própria não consome a cota | Unidade que o owner entende (PC3). Reivindicar antes fecha a corrida de dois pedidos no limite (lição do ZAP) | Tokens ou dólar por organização; conferir depois da chamada |
| C11 | Teto diário em dólar das chaves da plataforma e fatia máxima por organização, desde a primeira fase | Um cliente não pode esgotar o gasto de todos (MCP `spec-seguranca`, "Limites"; ZAP 091 S-2) | Só o limite do plano |
| C12 | `ai_usage`: uma linha por turno, sem conteúdo, gravada também em falha e em parada | Custo existe mesmo quando o turno falha; gravar uso nunca derruba a resposta (lições do ZAP) | Medir só turnos que terminam bem |
| C13 | O navegador manda só a mensagem nova; o histórico vem do banco. Corpo estrito: `system`, `tools`, `messages` e `model` livre vindos do cliente são recusados | O cliente não reescreve o passado nem as instruções | Protocolo padrão do `useChat` (manda o histórico inteiro) |
| C14 | **Confirmação por clique na conversa.** A aprovação nativa do AI SDK (`toolApproval`) não é usada | A do SDK pausa antes do `execute`: não lê o alvo, não mostra antes e depois, não prende a confirmação ao estado lido, e a decisão volta pelo histórico do cliente. O núcleo de ferramentas já tem `tool_confirmation` (MCP D12, D22) | `toolApproval` com assinatura `experimental_`; código de confirmação devolvido ao modelo, como no MCP |
| C15 | **Exclusão por aprovação na conversa**, com `tool_approval`, executada com a sessão de quem clicou. A decisão é função do núcleo, cada adaptador com a sua rota | É a mesma garantia do MCP (D31), com o botão ao lado do pedido. O chat não pode depender das rotas do módulo MCP | Mandar a pessoa à tela de aprovações do MCP |
| C16 | O turno termina no servidor mesmo com o navegador fechado; parar é um pedido explícito (`POST …/stop`) | A pessoa troca de tela e a resposta não some (RF-03); abortar na desconexão e terminar no servidor são opostos, e a spec escolhe um | Abortar quando a conexão cai |
| C17 | Sem retomada do streaming no meio: ao reabrir, a tela consulta a conversa até o turno acabar | Retomar exige Redis (`resumable-stream`), que o Bizu não tem | Redis; reprodução por tabela de pedaços |
| C18 | Conversa **privada da pessoa**: nem o owner nem o suporte da plataforma leem. A organização vê só atividade e contagens | É onde a pessoa pensa em voz alta; abrir à gestão muda a natureza da ferramenta e o texto legal | Owner com acesso de leitura |
| C19 | `ai_message.parts` em coluna `json`, não `jsonb`, mais uma coluna de texto para a busca | `jsonb` reordena chaves e quebra o cache de prompt do provedor (documentação do AI SDK); ninguém consulta dentro das partes | `jsonb` com índice GIN |
| C20 | Título da conversa = começo da primeira mensagem, sem chamada de modelo; a pessoa renomeia | Custo zero e nada vai ao provedor a mais | Título gerado por LLM (fica como melhoria) |
| C21 | Teto próprio do chat por organização (`ai_tenant_setting`: áreas, editar, pedir exclusão, dados pessoais), separado do teto do MCP | Superfícies e riscos diferentes (o chat é interno e com clique; o MCP manda dados a um aplicativo de fora), e cada módulo sai sozinho | Reusar `mcp_tenant_setting` |
| C22 | Componentes e páginas do chat ficam no núcleo, inertes e carregados sob demanda; o que sai apagando a pasta é o servidor (`src/lib/ai-chat/`) e cada provedor | É o padrão que a spec do MCP adotou para `src/components/assistants/`. O README do módulo lista os arquivos para remover a interface por completo | Sistema de "slots" de interface só para este módulo |
| C23 | Portal: escopo `portal` no núcleo de ferramentas, só leitura, por lista nominal de rotas (PC5). Muda a spec do MCP | O projeto derivado ganha o chat do portal nas consultas que declarar ("meus pedidos"); o MCP continua sem portal (MCP D23) | Injetar os dados do cliente no prompt (não escala para listas e foge do registro) |
| C24 | `/admin`: mesmo motor, escopo `platform`, conjunto `plataforma`, só `platform_owner` com 2FA, sempre com a chave da plataforma | As travas são as de MCP D24, sem implementação nova | `platform_support` conversando; escrita no `/admin` |
| C25 | Modo estrito de ferramentas desligado por padrão; a validação que vale é a do Zod no `runTool` | Evita os tetos do modo estrito (20 ferramentas na Anthropic) e diferenças entre provedores; `toStrictJsonSchema` fica para o provedor que exigir | Estrito em todos |
| C26 | A resposta do modelo é exibida como markdown **sem HTML e sem imagem**; link só `https`, com o endereço visível | A CSP aceita imagem de qualquer `https:`: uma imagem com dado na URL é canal de exfiltração por injeção de prompt | Liberar imagens; restringir pela CSP (afetaria o resto do app) |
| C27 | O chat é recusado em sessão personificada | Conversa é privada, e a cota é da organização | Permitir leitura |
| C28 | Raciocínio do modelo não é guardado nem exibido; a tela mostra só "pensando" | É texto longo, caro de guardar e sem valor para a pessoa; alguns provedores proíbem expor | Guardar e mostrar recolhido |

## Impacto no MCP

Esta spec **muda** a spec do MCP. Nada do que o MCP expõe muda (ele segue com 37 ferramentas e sem
portal); muda o núcleo de ferramentas, que os dois dividem. Os arquivos de `docs/specs/mcp/` foram
editados neste mesmo commit.

| # | Mudança | Motivo | Onde foi editado |
|---|---|---|---|
| 1 | **Confirmação por clique** no núcleo: com `via: "assistant"`, `requireConfirmation` grava o registro e devolve `confirmacao_pendente` **sem código**; quem consome é `confirmByClick`, chamado pela rota do chat com a sessão da pessoa. Código nunca é aceito nessa origem | No MCP o modelo recebe o código e pode encadear as duas chamadas; no chat a garantia de que um humano viu é possível, e a spec do MCP já a prometia (D22) sem descrever o mecanismo | `spec-ferramentas.md` ("Confirmação"), `spec.md` (D22 e "Portas") |
| 2 | **Decisão de aprovação no núcleo**: `decideApproval` em `src/lib/tools/approval.ts`. O MCP mantém a sua rota e a sua tela, que passam a chamar a função; o chat tem a própria rota. A frase fixa do desfecho depende da origem | A rota de aprovar vivia só no módulo MCP; sem ele o chat não excluiria | `spec-ferramentas.md` ("Exclusão") |
| 3 | **Variáveis do núcleo renomeadas**: `MCP_CONFIRMATION_TTL_MIN`, `MCP_APPROVAL_TTL_MIN` e `MCP_CALL_RETENTION_DAYS` viram `TOOL_*` | Governam tabelas `tool_*`, que existem e são usadas sem o módulo MCP | `spec.md` (variáveis), `spec-ferramentas.md`, `spec-seguranca.md` |
| 4 | **Escopo `portal`**: `ToolScope` ganha `"portal"`; principal com pessoa do portal; invariantes (só `read`, só `GET`, só o conjunto `portal`, lista nominal `PORTAL_READABLE`); `tool_call` com ator do portal; `selectTools` com a regra de escopo. O MCP não usa (D23 continua) | Decisões PC1 e PC5: chat do portal que consulta os próprios dados | `spec-ferramentas.md` (tipos, invariantes, conjuntos, lista negra, tabelas), `spec.md` (D23, pontos de contato) |
| 5 | **Rotas do chat na lista negra** do despachante: `/api/ai/*`, `/api/admin/ai/*`, `/api/portal/ai/*` | Nenhuma ferramenta pode conversar com o próprio chat, ler conversa de outra pessoa ou mexer em chave de provedor | `spec-ferramentas.md` (`BLOCKED_ROUTES`) |

Ferramentas novas no registro (não são do MCP):

| Ferramenta | Faz | Rota | Conjunto | Categoria | Permissão | Confirmação | Dado pessoal |
|---|---|---|---|---|---|---|---|
| `contexto_do_portal` | Organização, nome da pessoa e o que o assistente do portal pode. "Chame primeiro" | `GET /api/portal/me` | `portal` | read | – | nenhuma | sim, só o da própria pessoa |
| `ler_meu_cadastro` | O cadastro da própria pessoa naquela organização (os campos que o portal mostra) | `GET /api/portal/customer` | `portal` | read | – | nenhuma | sim, só o da própria pessoa |

- **Total do registro:** 39 ferramentas (as 37 do MCP e as 2 do portal). O MCP continua expondo 37.
- **Peso:** o conjunto `portal` cabe em 1.000 tokens; teto próprio em `registry.test.ts`.
- **Vai junto:** nomes escritos à mão no teste de registro, snapshot, `tech/31-mcp.md`.
- **O chat em si não vira ferramenta MCP:** conversas são privadas (C18) e chave de provedor é
  segredo (MCP D13). `ler_plano_e_uso` passa a mostrar `ai_messages_month`, porque lê `/api/me`.
- **Ordem de implementação:** se o chat vier antes do MCP, `hasFeature` e a fatia do principal da
  fase M1a, `audit_log.via` da M1b e a fase M2 são implementadas como estão escritas lá, com `via: "assistant"` como primeiro
  adaptador (`spec-plano.md`). `docs/specs/mcp/spec-plano.md` ganhou a nota dessa dependência.
- **O que não foi tocado no MCP:** `prd.md` e `spec-autorizacao.md` (OAuth, conexões, telas).
  A pergunta QC1 (renomear a tela "Assistentes") é sugestão, não edição.

## Costuras para o item 3 (agentes, sub-agentes, playground, RAG, fine-tuning)

Decidido aqui para não ser reaberto; **nada disto é implementado nesta spec**.

- **Camada de modelo:** `streamModel` e `generateModel` recebem `purpose` (`chat` hoje; `agent`,
  `playground`, `embedding` depois), e `ai_usage.purpose` já existe. Limite, orçamento e medição
  valem para qualquer propósito sem código novo.
- **Catálogo:** `ai_model.kind` nasce com `chat`; `embedding` entra por migration que amplia o
  `CHECK`. O módulo de provedor tem métodos opcionais (`createEmbeddingModel?`), ausentes hoje.
- **Serviços específicos do provedor** (PC4): embeddings, fine-tuning, batch e upload de arquivo
  entram pelo módulo do provedor direto, nunca pelo OpenRouter, e é para isso que as quatro chaves
  diretas existem desde já.
- **Ferramentas:** agente é `via: "agent"` no mesmo `runTool`. O adaptador do chat
  (`toAiSdkTools`) fica em `src/lib/ai/tool-adapter.ts`, fora do módulo do chat, para o agente usar.
- **Instruções:** `buildInstructions` recebe blocos ordenados (plataforma, produto, organização,
  contexto de tela). Agente entra como mais um bloco; RAG, como ferramenta de leitura (MCP,
  "Portas").
- **Conversa:** `ai_thread` não tem coluna de agente. A spec 3 decide se agente conversa no mesmo
  thread ou em tabela própria.
- **O que este desenho proíbe ao item 3:** segundo registro de ferramentas; chave de provedor fora
  de `src/lib/ai/keys.ts`; chamada a provedor sem passar por `streamModel` ou `generateModel` (sem
  medição não roda); `baseURL` vinda de tenant; modelo por string.
- **Otimização de contexto (item 4):** rule `ai-chat.md` com `paths:` e skill `ctx-ai-chat` já
  seguem o orçamento de `ai-engineering.md`.

## Perguntas em aberto

- **Do proprietário:** QC1 a QC6, no PRD, cada uma com a fase em que fecha.
- **Técnicas, que dependem de execução:** os 15 itens de "O que a AC0 precisa provar"
  (`spec-plano.md`), cada um com o plano B escrito.
- **Medições que só existem com código:** custo de renderização do markdown em respostas longas
  (AC2); custo por turno com a lista inteira de ferramentas em cada provedor (AC3); tempo até a
  primeira palavra (AC0, item 13, e de novo na AC2).

## O que foi e o que não foi conferido

**Conferido no código do Bizu (2026-12-24):** as guardas e funções citadas existem com esses nomes
(`requireAuth`, `requireTenant`, `requirePermission`, `requirePlatform`, `missingPlatform2fa`,
`requirePortalAuth`, `requirePortalTenant`, `sameOrigin`, `jsonBodyLimitOf`, `validId`,
`blockWhileImpersonating`, `rateLimit`, `confirmIdentity`, `encryptSecret`, `decryptSecret`,
`maskSecret`, `rotateCredentials`, `withTenant`, `withScope`, `withPlatformData`, `scopedPolicy`,
`tenantPolicy`, `permissionsOf`, `assertWithinLimit`, `deleteCustomer`, `logError`); as rotas
`GET /api/portal/me`, `GET /api/portal/customer`, `/api/files` e `/api/me`; o catálogo de
permissões (não há recurso `ai_chat` nem `assistant` hoje); `consentKinds` (`terms`, `privacy`,
`marketing`); `platform_setting` como chave e valor; a CSP (`img-src` com `https:`,
`connect-src 'self'`); a exclusão de compressão do `Caddyfile` para as rotas de SSE; os menus e
`src/routes.ts`; o padrão de descoberta de módulos e o `check:module-removal`; os jobs
`maintenance.prune`, `lgpd.export` e `lgpd.delete`; Postgres 16 no `compose`; **o portal não tem
rota de faturas**; **`hasFeature` e `usage_counter` não existem** no código.

**Conferido no npm:** as versões e licenças de `spec-referencias.md`.

**Lido e não executado:** toda a API do AI SDK 7 citada (`streamText`, `instructions`, `stopWhen`,
`toUIMessageStream`, `useChat`, `DefaultChatTransport`, `toolApproval`, `consumeStream`, uso de
tokens). A existência de `toolApproval` foi relida no repositório; o resto vem da leitura feita
por subagentes.

**Não conferido:** o que o núcleo de ferramentas do MCP fará de fato (não tem código: a spec dele
é a referência); o comportamento do streaming e do aborto com `@hono/node-server`; o pacote do
OpenRouter (custo, privacidade, erros); o modo de continuar um turno sem mensagem nova no
`useChat`; o schema portátil sem modo estrito em cada provedor; o raciocínio na continuação;
tamanho do pacote no navegador; qualquer nome de modelo; preços; os termos de retenção de dados
de cada provedor; o conteúdo das pastas `ee/` do Mastra (só a licença foi lida, de propósito).

## Atualização de contexto

Feito nesta sessão (só documentação): `docs/context/INDEX.md` (linha da feature) e
`docs/context/status.md` ("Programas em planejamento").

A fazer junto com o código, por fase:

- [ ] `docs/context/tech/33-ia-modelos.md` (novo): camada de modelo, provedores, chaves, uso e
      custo. O número 32 fica livre: a spec do MCP o reserva para `32-ferramentas.md`
- [ ] `docs/context/tech/34-assistente-chat.md` (novo): turno, persistência, ferramentas, telas
- [ ] `docs/context/INDEX.md`: trocar a linha de planejamento pelas linhas dos dois arquivos
- [ ] `docs/context/core.md`: a regra "o servidor é dono da conversa" e a camada de modelo
- [ ] `docs/context/receitas.md`: "provedor de IA novo", "modelo novo no catálogo" e "ferramenta
      do portal"
- [ ] `docs/context/status.md`: fases AC0 a AC9
- [ ] `tech/06-hono-api.md`, `07-banco-drizzle.md`, `11-dashboard.md`, `21-tenant-rbac.md`,
      `23-billing-planos.md`, `25-portal-clientes.md`, `26-seguranca.md`, `27-lgpd-arquivos.md`,
      `lgpd.md`, `14-deploy.md`, `infra-deploy.md`, `16-bugs-riscos.md`: o trecho de cada um
- [ ] `CLAUDE.md`: regras inegociáveis novas (histórico só do banco; chave de provedor só em
      `src/lib/ai/keys.ts`; resposta do modelo sem imagem nem HTML)
- [ ] Rules `.claude/rules/ai-chat.md` e `.cursor/rules/ai-chat.mdc` (em par), com `paths:`
      `src/lib/ai/**`, `src/lib/ai-chat/**`, `src/components/ai-chat/**`
- [ ] Skill `ctx-ai-chat`
- [ ] `README.md`: o recurso, as variáveis e o link do guia; `docs/guides/assistente-ia.md` (novo)
- [ ] `src/lib/ai/providers/README.md`: como escrever um provedor
- [ ] `CHANGELOG.md` e `atualizar-template.md`: migrations, variáveis e pacotes novos
