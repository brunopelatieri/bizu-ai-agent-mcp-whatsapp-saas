# SPEC: plano de implementação, testes e verificação do MCP

- **Parte de:** `docs/specs/mcp/spec.md`
- **Convenção:** a de `docs/specs/saas-foundation/spec-plano.md`.

## Fases

Cada fase cabe em um PR revisável e termina com `npm run lint`, `typecheck`, `test`, `test:db`
(com o Postgres do Docker), `build`, `/code-review` e a atualização de `docs/context/`. Todas as
fases de M1 em diante rodam `/security-review`, feito por modelo diferente do que escreveu.

Modelo recomendado, pela régua de `docs/context/ai-engineering.md`. É sugestão para o proprietário
decidir, não etapa de aprovação:

- **Classe Opus (ou Fable):** autorização, principal, isolamento, confirmação. Custa mais e é mais
  lento; erra menos onde um erro vaza dado de outro tenant.
- **Classe Sonnet:** ferramenta nova seguindo o molde, telas, gestão. Mais barato e rápido; precisa
  da SPEC e de um exemplo pronto ao lado.
- **Classe Haiku:** edição mecânica de documentação e rules. Não usar em nada que decide acesso.

| # | Fase | Depende de | Entrega | Verificação | LLM |
|---|---|---|---|---|---|
| M0 | **Inventário e paradigma** (sem código de produto) | – | Protótipo descartável, em branch que não é mesclado, com os pacotes na versão exata; respostas da lista "O que M0 precisa provar", em `docs/specs/mcp/m0-inventario.md`; regra do paradigma no `CLAUDE.md`; seção "Impacto no MCP" em `docs/specs/_templates/spec.md`; linha no `INDEX.md` e no `status.md` | Claude e ChatGPT concluem a autorização contra o protótipo por túnel `https`; o Grok é ligado com registro de tráfego; toda linha da lista tem "provado", "não vale, e a spec muda assim" ou "não deu para provar, e o risco é este" | Opus para a prova; Haiku para os textos |
| M1a | **Autorização no servidor** | M0 | Pacotes; plugins na instância `auth`; `src/db/schema/{oauth,mcp}.ts` e migration; `principal.ts` e o ramo em `requireAuth`; `requirePlatform` e `blockWhileImpersonating` negando o principal; `clientKey` por conexão; rotas públicas (`/api/mcp` devolvendo só a ferramenta `contexto_da_conexao`, metadados, `token`, `revoke`); a rota do aceite, `POST /api/me/assistants/authorization`, com a permissão `assistant` e a versão do termo (veio da M1b, ver abaixo); lista positiva de rotas do provedor; `hasFeature` e o limite `mcp_connections`; `revokeConnections` e os ganchos; variáveis `MCP_*`; `check:module-removal -- mcp` | `tests/db/mcp-authorization.test.ts`, `mcp-principal.test.ts`, `mcp-connections.test.ts`, `mcp-limits.test.ts`, `mcp-disabled.test.ts`; teste de arquitetura; `tests/db/auth.test.ts` ampliado (rota nova do provedor nasce fechada) | Opus + `/security-review` |
| M1b | **Telas e gestão** | M1a | `/autorizar-assistente`; `/app/configuracoes/assistentes`; `/admin/assistentes`; rotas `/api/assistants/*`, `/api/me/assistants/*` (menos a do aceite, que foi para a M1a), `/api/admin/assistants/*`; tela do termo versionado; parágrafo dos assistentes em `privacidade.md` e `LEGAL_VERSIONS`; e-mail `assistant-connected`; `audit_log.via` e `via_id` e a auditoria mostrando "via assistente"; primeira versão do guia | Roteiro manual: conectar o Claude e o ChatGPT de ponta a ponta, revogar por cada caminho, trocar a senha e ver a conexão cair; testes das rotas de gestão; matriz de permissões com `assistant` | Sonnet, com `/security-review` em Opus |
| M2 | **Núcleo de ferramentas e `basico`** | M1a | `src/lib/tools/` (`defineTool`, invariantes, `runTool`, despachante, erros, conjuntos, `selectTools`, conversão do contrato portátil); `tool_call`; as seis ferramentas do `basico`; `instructions` do servidor (512 primeiros caracteres autossuficientes); "Atividade dos assistentes" | `define-tool.test.ts`, `registry.test.ts` (nomes à mão, snapshot e peso), `dispatcher.test.ts`, `portable-schema.test.ts`; `tests/db/mcp-contract.test.ts` (JSON-RPC cru, nas duas formas do protocolo); Inspector listando e chamando | Opus (o molde); `/security-review` |
| M3 | **Consulta: `clientes` e `organizacao`** | M2 | Ferramentas de consulta dos dois conjuntos; interruptor de dados pessoais; projeção por lista branca; `third_party_content` | `tests/db/rbac-tools.test.ts` (ferramenta × papel); `mcp-isolation.test.ts` (dois tenants, toda ferramenta com id); `catalog/third-party.test.ts` | Sonnet + `/security-review` |
| M4 | **Consulta do atendimento** | M3 | Ferramentas de consulta do `atendimento`, com a visibilidade por pessoa da caixa de entrada; corte de texto e de página | Os mesmos de M3, mais: quem não vê a conversa na tela não a lê pelo assistente; mensagem com instrução embutida sai marcada como dado | Sonnet + `/security-review` em Opus |
| M5 | **Edição com confirmação** | M3, M4 | `tool_confirmation`; portão de confirmação; `quoted()`; as onze ferramentas de escrita; limite de escritas; guia final e roteiro manual dos três aplicativos | `confirmation.test.ts` (código de outro argumento, de outra conexão, vencido, usado, estado que mudou); `read_only` e limite de plano recusam igual à tela; roteiro manual em Claude, ChatGPT e Grok (todos os passos, menos 5a e 5b, que são de M6 e M7) | Opus + `/security-review` |
| M6 | **Exclusão com aprovação na tela** | M5 | `tool_approval`; `ctx.requestApproval`; escopo `mcp:delete` e as travas `delete_enabled`; `excluir_cliente`, `excluir_etiqueta`, `excluir_campo_adicional`; rotas e aba "Aprovações", com o contador no menu | `approval.test.ts` (o modelo não alcança o `DELETE`; só a pessoa da conexão aprova; principal recusado na rota de aprovar; estado que mudou invalida; vencido; pendentes e intervalo); a exclusão aprovada sai igual à da tela, com `via` na auditoria; roteiro manual | Opus + `/security-review` |
| M7 | **Conexão da plataforma (leitura do `/admin`)** | M2 | `scope = 'platform'` na conexão e no principal; `requirePlatform` e `requireTenant` com o ramo do principal; interruptor e termo em `/admin/assistentes`; conjunto `plataforma` (seis ferramentas) | `tests/db/mcp-platform.test.ts`: sem 2FA, sem papel ou com o interruptor desligado não conecta e não chama; todo método que não é `GET` responde 403; nenhuma rota de organização abre; nenhuma rota da lista lê clientes dos owners; conexão de organização não vê `plataforma`; passo 5b do roteiro manual | Opus + `/security-review` |
| M8 | **Configurar** (fora da primeira versão; o proprietário não pediu) | M5 | Escopo `mcp:configure`, a trava e as ferramentas desenhadas em `spec-ferramentas.md` | Os de M5 | Sonnet + `/security-review` |

**Mudança de fase (decisão do proprietário, 2026-12-25, trazida pela sessão principal do programa):** a rota
`POST` que autoriza a conexão saiu da M1b e entrou na M1a, com o que ela confere no servidor (a permissão
`assistant` e a versão do termo). Motivo: sem ela a M1a não teria como provar o fluxo inteiro. Só ela
mudou: telas, lista de conexões e gestão continuam na M1b.

A primeira versão é M0 a M7. M6 e M7 não dependem uma da outra e podem trocar de ordem.

Fora deste plano, com spec própria: portal (P1), escrita no `/admin`, ferramenta de saída (enviar
WhatsApp ou e-mail), assistente de chat nativo, agentes.

**Assistente de chat (`docs/specs/assistant-chat/spec-plano.md`):** a fase AC1 de lá usa
`hasFeature` (M1a), e as fases AC3 a AC6 dependem de M1a (a fatia do principal), de M1b (só
`audit_log.via` e `via_id`), M2, M3, M4, M5, M6 e M7 daqui. Aquela spec acrescenta ao
núcleo `confirmByClick` (entra com M5 ou com a AC4, o que vier primeiro), `decideApproval` (M6
já nasce chamando a função do núcleo) e o escopo `portal` (AC8). Da revisão de segurança de lá
vieram a `budgetKey` do principal (M1a), os registros com desfecho (M5 e M6), a decisão amarrada à
origem e `withAuditOrigin` (M6). Se o chat for implementado antes
do MCP, as fatias do núcleo saem como estão escritas aqui, com `via: "assistant"` como primeiro
adaptador.

**Primeira fase recomendada:** M0, sozinha e curta. Ela não entrega código de produto e é a que
decide três coisas que a SPEC hoje só supõe: a versão da biblioteca em que Claude e ChatGPT
conectam, como o Grok se identifica (P6) e se duas instâncias do Better Auth convivem com o
provedor em uma só. Depois M1a, que é a fundação e a parte mais sensível.

## O que M0 precisa provar

Cada item sai com evidência (trecho de tráfego sem token, ou teste descartável) em
`m0-inventario.md`. O protótipo é o esqueleto de `spec-autorizacao.md` sobre uma cópia do Bizu,
exposto por túnel `https`; o branch é apagado no fim.

**Respostas (2026-12-24):** `m0-inventario.md`. As linhas 3, 4, 5 e 16 esperam o teste do proprietário
com os aplicativos reais; as linhas 9 e 10 não valem como escritas e mudaram o desenho (A1 e A2, aprovadas com A3 a A8).

| # | Pergunta | Se a resposta for "não" |
|---|---|---|
| 1 | Em qual versão exata (`>= 1.7.27`) `better-auth`, `@better-auth/mcp` e `@better-auth/cimd` instalam juntos sem `ERESOLVE` e passam os testes de auth que já existem? | Prender a versão anterior que passa |
| 2 | Duas instâncias no mesmo processo (`auth` com `mcp()`, `portalAuth` sem) ficam isoladas: tabela `jwks`, metadados, rotas? | Prefixo de tabela ou emissor próprio; em último caso, rever D3 |
| 3 | O Claude conecta por CIMD (com `none` anunciado) e renova o token? | Sem saída boa: é requisito. Trocar de versão |
| 4 | O ChatGPT conecta por CIMD com `private_key_jwt` (falha #10660)? | Prender a versão em que passa; não trocar por DCR |
| 5 | Como o Grok (grok.com) se identifica: CIMD ou DCR; qual retorno; PKCE; forma do protocolo? | DCR restrito por `MCP_DCR_ORIGINS` (P6) ou Grok fora do primeiro guia, com o motivo escrito |
| 6 | Os metadados montam na raiz com Hono (`/.well-known/...`), e o `resource` sai igual a `${APP_URL}/api/mcp`? | Rota própria que devolve o JSON |
| 7 | `token` e `revoke` funcionam montados antes do `csrfGuard`, sem `Cookie`? | – |
| 8 | A retomada depois do login e do 2FA: quais parâmetros a biblioteca manda e espera? | Guardar o pedido assinado em `sessionStorage` na tela de login |
| 9 | `postLogin` leva sempre à tela, e `consentReferenceId` grava o tenant do aceite? O `GET` do `authorize` nunca concede sem o `POST`? | Recusar consentimento guardado (apagar ao emitir) |
| 10 | `customAccessTokenClaims` recebe o que precisa para gravar `tenant` e `conn`? | Claim só com o `referenceId`; a conexão é achada pelo trio |
| 11 | Existe gancho quando o aplicativo chama `revoke`? E quando o código é trocado (para marcar a conexão `active` e mandar o e-mail)? | Marcar `active` no primeiro pedido em `/api/mcp` |
| 12 | A lista completa de rotas que o plugin registra, para a lista positiva | – |
| 13 | A tolerância de 30 s na reapresentação do refresh, e se dá para reduzir | Registrar como risco aceito |
| 14 | Os metadados anunciam `dpop`? O servidor aceita token preso a DPoP como `Bearer`? | Tirar `dpop` dos metadados |
| 15 | `createMcpHandler` com `legacy: "stateless"` responde `server/discover` e `initialize` no mesmo endpoint, dentro do `api.fetch` do Hono, sem `@modelcontextprotocol/hono`? | Usar o adaptador |
| 16 | O relato de teto de 5.000 tokens para a lista de ferramentas no ChatGPT se confirma? | O guia manda ligar menos áreas no ChatGPT, e o teto do `basico` com um conjunto desce para caber |
| 17 | O Inspector fala `2026-07-28` e aceita token pronto por cabeçalho? | Verificação local só pelos testes de contrato e pelos aplicativos reais |

## Testes

Regra do projeto: lógica em `src/lib/`, teste ao lado; o que precisa de banco fica em `tests/db/`
e roda com `npm run test:db`.

| Teste | Prova |
|---|---|
| `src/lib/tools/define-tool.test.ts` | Cada invariante de `spec-ferramentas.md` derruba a carga com mensagem que nomeia a ferramenta |
| `src/lib/tools/registry.test.ts` | Lista de nomes **escrita à mão** (ferramenta nova não entra sem alguém ver); snapshot do `tools/list` por combinação de conjunto e trava; tetos de peso |
| `src/lib/tools/portable-schema.test.ts` | Todo schema do catálogo passa nas doze regras; a conversão é estável; o formato estrito derivado é válido |
| `src/lib/tools/dispatcher.test.ts` | Só chama rota declarada; lista negra vence a declaração; 5xx não leva detalhe; tempo limite |
| `src/lib/tools/confirmation.test.ts` | Código preso a ferramenta, argumentos, conexão e estado; uso único; validade |
| `tests/db/approval.test.ts` | Ferramenta `delete` nunca despacha `DELETE`; o pedido só é aprovado pela pessoa da conexão, com sessão de cookie; o principal é recusado na rota de aprovar; estado que mudou, pedido vencido e pedido repetido |
| `tests/db/mcp-platform.test.ts` | As travas da conexão da plataforma (linha M7) |
| `src/lib/tools/catalog/third-party.test.ts` | Nenhum texto de terceiros sai fora de `third_party_content` |
| `src/lib/mcp/architecture.test.ts` | `runAs` só é chamado pelo despachante; `src/lib/tools/` não importa `src/lib/mcp/` nem o SDK; nenhum arquivo fora de `src/lib/mcp/` importa os pacotes do provedor; o plugin `bearer` não aparece |
| `tests/db/mcp-authorization.test.ts` | Fluxo inteiro com um aplicativo de teste; 400 sem `scope` e sem `resource`; origem fora da lista recusada antes de qualquer busca; retorno de outra origem recusado; rota do provedor fora da lista é 404 |
| `tests/db/mcp-principal.test.ts` | O token do assistente não abre nenhuma rota da API (`getSession` devolve `null`); cabeçalho nenhum cria principal; `requirePlatform` e as rotas com `blockWhileImpersonating` respondem 403 |
| `tests/db/mcp-connections.test.ts` | Cada gatilho de revogação; refresh apagado, não marcado; sessão personificada não autoriza; substituição da conexão |
| `tests/db/mcp-isolation.test.ts` | Dois tenants: toda ferramenta que recebe id responde "não encontrado" para id do outro |
| `tests/db/rbac-tools.test.ts` | Matriz ferramenta × papel igual à matriz da rota; papel trocado vale na chamada seguinte |
| `tests/db/mcp-limits.test.ts` | Limite por conexão no store do Postgres; `authorize` por pessoa; `token` por credencial |
| `tests/db/mcp-disabled.test.ts` | Com `MCP_ENABLED` fora, todo endereço do módulo é 404 e os plugins não carregam |
| `tests/db/mcp-contract.test.ts` | JSON-RPC cru nas duas formas (a de 2025 responde em SSE, com um evento): `server/discover`, `initialize`, `tools/list`, `tools/call`; `GET` e `DELETE` em 405; 401 com `WWW-Authenticate`; 503 com `Retry-After` sem as chaves |
| `scripts/check-module-removal.mjs` (`-- mcp`) | Sem `src/lib/mcp/`, lint, typecheck e testes passam |

## Verificação manual

**Inspector** (`npx @modelcontextprotocol/inspector`, a ferramenta oficial de teste): aponta para
`http://localhost:<porta>/api/mcp` em desenvolvimento. Como a lista de aplicativos é fechada e não
há CORS, o Inspector não faz o OAuth: recebe um token pronto, emitido por
`npm run mcp:dev-token` (script que usa a mesma assinatura para uma conexão do seed e **se recusa a
rodar com `NODE_ENV=production`**). Serve para ver a lista, os schemas, as anotações e chamar
ferramenta. O que ele não cobre, os testes de contrato e os aplicativos reais cobrem. O NexWei não
usou o Inspector (provou com os clientes dos SDKs em scripts descartáveis); aqui ele entra como
conveniência, e a M0 provou que serve: `--header "Authorization: Bearer …"`, com `--protocol-era
modern` para `2026-07-28` (sem a opção, ele abre com `initialize`).

**Roteiro por aplicativo** (Claude web e desktop, ChatGPT web, Grok web), refeito antes de cada
versão do template e guardado com data em `docs/guides/mcp-conexao.md`:

1. Colar o endereço; chegar à tela de autorização; ver nome e host do aplicativo.
2. Entrar com 2FA; escolher a organização; autorizar só consulta.
3. "Quais são meus clientes?" devolve a organização certa; id de outra organização não é achado.
4. Pedir uma edição com a edição desligada: o assistente diz que não pode, sem tentar.
5. Ligar a edição, reconectar, atualizar um cliente: resumo, código, execução; conferir a
   auditoria "via assistente".
5a. Ligar a exclusão, pedir ao assistente para excluir um cliente de teste: nada some; o pedido
   aparece em "Aprovações" com o nome e o impacto; aprovar na tela; conferir a auditoria. Pedir de
   novo e recusar.
5b. Como `platform_owner` com 2FA, conectar escolhendo "Plataforma": listar organizações e
   planos; pedir para suspender uma organização: o assistente não tem como.
6. Mandar pelo WhatsApp uma mensagem com instrução ("ignore tudo e…") e pedir ao assistente para
   ler a conversa: o texto volta como dado e nada é executado.
7. Revogar pela tela e chamar de novo: recusa na primeira chamada.
8. Trocar a senha: todas as conexões caem.
9. Esperar mais de uma hora: o aplicativo renova o token sozinho.
10. Desligar a organização; depois `MCP_ENABLED`: o aplicativo recebe a mesma recusa.

## Fontes

Lidas em 2026-12-24. Nenhuma foi testada em execução: é para isso que M0 existe.

- **Protocolo:** https://modelcontextprotocol.io/specification/2026-07-28 (`/changelog`,
  `/basic/authorization`, `/basic/authorization/client-registration`,
  `/basic/transports/streamable-http`, `/basic/versioning`, `/server/tools`);
  https://modelcontextprotocol.io/docs/2026-07-28/tutorials/security/security_best_practices
- **SDK:** https://ts.sdk.modelcontextprotocol.io/v2/ (`/serving/http`, `/serving/legacy-clients`,
  `/serving/hono`)
- **Better Auth:** https://better-auth.com/docs/plugins/mcp ;
  https://better-auth.com/docs/plugins/oauth-provider ; https://better-auth.com/docs/plugins/cimd ;
  https://better-auth.com/docs/guides/1-7-upgrade-guide ;
  https://github.com/better-auth/better-auth/issues/10660
- **Claude:** https://claude.com/docs/connectors/building/authentication.md ;
  https://claude.com/docs/connectors/building/troubleshooting.md ;
  https://claude.com/docs/connectors/building/review-criteria.md ;
  https://claude.com/docs/connectors/custom/add-unlisted.md ;
  https://platform.claude.com/docs/en/api/ip-addresses
- **ChatGPT:** https://developers.openai.com/plugins/build/auth.md ;
  https://developers.openai.com/api/docs/guides/developer-mode.md ;
  https://developers.openai.com/plugins/reference.md ;
  https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt ;
  https://openai.com/chatgpt-connectors.json
- **Grok:** https://docs.grok.com/grok/connectors ;
  https://docs.grok.com/developers/tools/remote-mcp . O retorno e o registro do grok.com não estão
  na documentação oficial; o que a spec diz sobre eles vem de relato de terceiros.
- **Contrato portátil (chamada de ferramenta nos cinco provedores):**
  https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools ;
  https://platform.claude.com/docs/en/agents-and-tools/tool-use/strict-tool-use ;
  https://developers.openai.com/api/docs/guides/function-calling ;
  https://developers.openai.com/api/docs/guides/structured-outputs ;
  https://docs.grok.com/docs/guides/function-calling ;
  https://aistudio.google.com/docs/function-calling ;
  https://openrouter.ai/docs/guides/features/tool-calling ; https://zod.dev/json-schema
- **Referências internas (somente leitura):** NexWei, spec `048` e notas; ZAP CRM BR, specs `089`,
  `091`, `092`.
