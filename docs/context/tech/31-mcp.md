# MCP: autorização dos assistentes

- **Escopo:** Como Claude, ChatGPT e Grok ganham (e perdem) acesso a uma organização ou à consulta do `/admin`: provedor OAuth, conexão, token, principal, `/api/mcp`, telas e rotas de gestão. As ferramentas ficam em `37-ferramentas.md`
- **Specs relacionadas:** `docs/specs/mcp/spec.md` (índice), `spec-autorizacao.md`, `spec-seguranca.md`, `m0-inventario.md`
- **Paths do código:** `src/lib/mcp/`, `src/api/mcp.ts`, `src/lib/auth/{principal,mcp-connections,mcp-module}.ts`, `src/lib/schemas/assistants.ts`, `src/db/schema/{oauth,mcp}.ts`, `src/lib/lgpd/mcp-data.ts`, `src/components/assistants/`, `src/pages/{authorize-assistant-page,app/assistentes-page,admin/assistants-page}.tsx`

## Estado atual (fases M0 a M7)

Módulo opcional, desligado (`MCP_ENABLED=false`): desligado, todas as rotas dele respondem 404. Pronto:
descoberta, autorização, troca e renovação do token, revogação, principal nas guardas, `/api/mcp` com as
consultas dos conjuntos `basico`, `clientes`, `atendimento`, `organizacao` e `conhecimento` e a edição de clientes e do atendimento, com
confirmação por código e o pedido de exclusão que a pessoa aprova na tela (`37-ferramentas.md`), as telas, o e-mail de conexão, a auditoria
"via assistente", a conexão da plataforma (abaixo) e o guia `docs/guides/mcp-conexao.md`.

**Sem prova com o aplicativo real:** ChatGPT (`private_key_jwt`) e Grok (registro dinâmico) foram feitos
pela spec e testados só com clientes simulados. Se um falhar, a autenticação não é afrouxada sem decisão
do proprietário.

| Peça | Arquivo | Papel |
|---|---|---|
| Descoberta do módulo | `src/lib/auth/mcp-module.ts`, `src/api/mcp.ts` | `import.meta.glob`: apagar a pasta basta. São duas entradas (`auth.ts` e `index.ts`) para o Better Auth não importar as guardas que o importam |
| Plugins | `src/lib/mcp/auth.ts` | `jwt`, provedor e `cimd`, só na instância `auth`; `bizu-mcp-guard` fecha o que não está em `OPEN_PROVIDER_ROUTES` |
| Rotas públicas | `public-routes.ts`, `token-routes.ts` | antes do `csrfGuard`, sem cookie; o `authorize` só é conferido aqui e segue para `authRoutes` |
| Aceite | `app-routes.ts` | `GET` (o que a tela mostra) e `POST /api/me/assistants/authorization` |
| Gestão | `management-routes.ts`, `management.ts`, `route-guards.ts` | conexões, teto da organização e visão da plataforma |
| Aviso | `notify.ts` | e-mail `assistant-connected` quando a conexão ativa; falha não desfaz |
| Conexão | `connections.ts` | claims, ativação e releitura a cada pedido (`currentConnection`) |
| Token | `token.ts` | assinatura EdDSA, emissor, audiência, validade; chaves em cache de 60 s |
| Teto | `sets.ts` (casca de `src/lib/tools/ceiling.ts`) | `withinCeiling` (aceite) e `effectiveAccess` (cada pedido); conjunto de módulo desligado sai em `availableSets` e não é oferecido nem vale |
| Plataforma | `platform-access.ts`, `platform.ts` | as travas, em um lugar só; aceite, interruptor e termo |
| Principal | `src/lib/auth/principal.ts` | `runAs`, lido por `requireAuth` |
| Revogação | `src/lib/auth/mcp-connections.ts` | núcleo: vale com o módulo desligado ou apagado |

## Do pedido ao token

1. O aplicativo lê os metadados e abre `GET /api/auth/oauth2/authorize`. O Bizu confere formato, recurso
   e aplicativo; erro é 400, nunca redirecionamento. Sem sessão vai ao login; com sessão, à tela
   `/autorizar-assistente` com a consulta assinada. Sempre: quem já autorizou vê a tela de novo.
2. O botão chama `POST /api/me/assistants/authorization`: sessão, `csrfGuard`, `blockWhileImpersonating` e,
   na organização **escolhida**, vínculo, `assistant:connect`, telefone, plano, 2FA, teto, versão do termo e vaga.
   Grava a conexão `pending` e só então chama `continue` e `consent` da biblioteca, em processo
   (`AsyncLocalStorage`); por fora as duas são 404. Resposta: `{ url }`.
3. `POST /api/auth/oauth2/token` troca o código. A conexão vira `active` e toma o lugar da anterior da
   mesma pessoa, aplicativo e organização. `pending` com mais de 10 minutos não ativa.

O access token (JWT, 1 h) leva `sub`, `tenant`, `conn`, `azp` e escopos, e só vale em `/api/mcp`. O
refresh dura 30 dias e troca a cada uso, com 30 s de tolerância para a repetição de rede.

**Recusas do aceite:** `ASSISTANT_FORBIDDEN` (403) é a mesma para não membro, sem permissão, desligado e
sem a feature, para não revelar qual; `ASSISTANT_ABOVE_CEILING` (403), `TENANT_2FA_REQUIRED` (403),
`PHONE_UNVERIFIED` (403), `PLAN_LIMIT_REACHED` (403), `TERMS_OUTDATED` (409), `ASSISTANT_REQUEST_INVALID` (400).

**Retomada depois do login:** a biblioteca manda ao `/login` a consulta assinada, e a rota do
`authorize` a troca por `next=/api/auth/oauth2/authorize?…`, sem assinatura, `prompt` nem `max_age`.
Só esse endereço faz o login e o 2FA carregarem a página inteira (`needsPageLoad`).

## Telas e rotas de gestão

| Tela | O que tem |
|---|---|
| `/autorizar-assistente` | aplicativo (hosts conferidos), organização, o que pode, áreas, termo, Autorizar e Recusar. O `GET` não grava nada |
| `/app/configuracoes/assistentes` | "Minhas conexões" (`connect`) e "Organização" (`manage`): seções independentes, para a M2 acrescentar a atividade |
| `/admin/assistentes` | interruptor, termo e conexões da plataforma (só o proprietário), instalação (só leitura), conexões por organização e aplicativos conhecidos |

| Rota | Quem |
|---|---|
| `GET /api/me/assistants/authorization` | sessão; lista só a organização em que a pessoa pode conectar agora |
| `GET`, `DELETE /api/me/assistants/connections[/:id]` | `assistant:connect`, só as próprias, na organização aberta |
| `GET`, `PUT /api/assistants/settings`; `GET`, `DELETE /api/assistants/connections[/:id]` | `assistant:manage` (owner) |
| `GET /api/admin/assistants` | `platform_owner` e `platform_support` |
| `DELETE /api/admin/assistants/connections/:id`, `PUT /api/admin/assistants/platform` | só `platform_owner` |

Toda rota de gestão: módulo ligado, `no-store`, **sem principal** (assistente não gerencia assistente),
mesma origem e limite; quem personifica lê, mas não muda nem revoga. Ligar, liberar dado de cliente ou
o pedido de exclusão pede a senha (e o 2FA), 10 tentativas por minuto. Desligar revoga todas as
conexões (`owner`). Em `read_only`, `requireTenant` recusa também revogar e desligar: cortam o acesso a
troca de senha, o aplicativo e o proprietário da plataforma. O texto do termo vem da API, para o
cliente não importar `src/lib/mcp/`.

`/api/me` devolve `modules.mcp`, que mostra o menu. `audit_log.via`/`via_id`: `tech/21-tenant-rbac.md`.

## Aprovações

O cartão "Aprovações", em `/app/configuracoes/assistentes`, lista os pedidos de exclusão das conexões **da própria pessoa** na organização
aberta, com o registro lido na hora. **Excluir** abre o diálogo da tela do cadastro, um pedido por vez; não há "aprovar todos". O número aparece no menu, em Configurações e na aba.

| Rota | O que faz |
|---|---|
| `GET /api/me/assistants/approvals` | Os pendentes. O registro é `ready` (nome e impacto), `changed`, `missing` ou `unreadable`; só `ready` tem **Excluir** |
| `GET /api/me/assistants/approvals/count` | Só o número, sem ler registro nem gastar as leituras |
| `POST /api/me/assistants/approvals/:id/approve` e `/refuse` | A decisão. 404 se não é dela; 409 `APPROVAL_UNAVAILABLE` ou `APPROVAL_CHANGED`; 500 `APPROVAL_UNKNOWN`; ou a resposta da própria rota de exclusão |

- **Três travas antes de o pedido existir:** `delete_enabled` da organização, `delete_enabled` da conexão e o escopo `mcp:delete`. Aprovar relê
  as duas primeiras, o plano, o conjunto e a conexão: fechou qualquer uma, o pedido some e não sai. Recusar só pede que o pedido seja dela.
- `refusePrincipal` (`approval-routes.ts`) recusa o assistente em todas, também na leitura; o token OAuth não é sessão e recebe 401;
  suporte personificado não decide. Nenhum `GET` muda nada.
- A leitura e o `DELETE` saem por `asPerson` com o cookie e o IP de quem clicou: o limite por cliente conta na pessoa.

## Reuso do refresh e do código

`tokenRoute` toma uma trava por refresh e olha antes da biblioteca. Refresh trocado fora da tolerância
revoga **só** a conexão dele (motivo `replay`) e responde `invalid_grant`. A biblioteca, sozinha, apagaria
tudo da pessoa no aplicativo, inclusive em outra organização. Por isso `/oauth2/revoke` trata aqui todo
refresh já trocado, também na tolerância. Código que já virou token e volta revoga a conexão que ele criou
(`replay`); sem `offline_access` não há refresh que ligue os dois, e resta o access token de 1 h.

## Conexão

`mcp_connection` tem RLS. Estados `pending`, `active` e `revoked`. Um índice único parcial garante uma
`active` por pessoa, aplicativo e organização. Revogar marca a linha e apaga refresh e consentimento na
mesma transação; o access token cai no pedido seguinte, porque a conexão é relida.

Quem revoga: a pessoa ou o aplicativo (`/oauth2/revoke`), troca de senha, remoção da equipe, banimento e
exclusão da conta (a agendada pela plataforma também) ou da organização. `currentConnection` também recusa,
sem revogar: papel sem `assistant:connect`, pessoa banida, com e-mail ou telefone pendente (`phoneAllows`: a
liberação vale só na organização da conexão) ou sem o 2FA que a organização exige, módulo desligado, plano sem `mcp`, organização suspensa ou bloqueada,
aplicativo fora da lista. `read_only` segue consultando, como na tela.

## Principal

`requireAuth` responde pelo principal quando há um, sem olhar o cookie, e as demais guardas seguem iguais.
`blockWhileImpersonating` o nega (`ASSISTANT_NOT_ALLOWED`); `requirePlatform` também, menos na conexão da
plataforma, abaixo; e `clientKey` conta por `budgetKey`. O principal nasce só em `runAs`, em processo, e só o despachante de ferramentas o chama: nenhum cabeçalho o cria. O chat (AC3) usa o mesmo.

## Conexão da plataforma

O proprietário consulta o `/admin` pelo assistente: `scope = 'platform'`, `tenant_id` nulo, `sets = {plataforma}`, sem
escrita nem exclusão. É outro tipo de conexão, nunca misturado: não vê ferramenta de organização, mesmo de quem é owner de
uma, e a de organização nunca vê `plataforma`.

**Travas** (`platform-access.ts`), conferidas na tela, no aceite, ao ativar e **a cada pedido**: papel `platform_owner` (o
suporte não conecta), 2FA ligado com qualquer `NODE_ENV`, `MCP_ENABLED` e o interruptor
`platform_setting.mcp_platform_enabled`, desligado por padrão (só o `true` do JSON liga). A recusa é
`ASSISTANT_FORBIDDEN`, sem dizer qual falta; ao trocar o código, `invalid_grant`.

| Onde | O que garante |
|---|---|
| Aceite | corpo estrito: `sets`, `tenantId` ou trava de escrita junto é 400. O escopo é estreitado a `mcp:read offline_access` |
| Token | leva `scope_kind: "platform"` e nunca `tenant`; os dois, ou nenhum, é 401 |
| `requireAuth` | principal da plataforma fora de `isPlatformRead` (só `GET`, caminho inteiro de `PLATFORM_READABLE`) é 403, em qualquer rota |
| `requirePlatform` | confere de novo a rota, o papel e o 2FA, e só aceita `via` `mcp` ou `assistant` (o chat do `/admin`, `34-assistente-chat.md`): agente fica fora |
| Rotas da lista | com o principal, não leem os clientes dos owners: `overview` e `users/:id` vêm sem eles, `?scope=portal` é 403 |

**Interruptor:** `PUT /api/admin/assistants/platform`. Ligar pede senha (e 2FA) e o termo (`MCP_PLATFORM_TERMS_VERSION`);
desligar não pede nada e revoga todas as da plataforma (`platform`). Aceite, ativação e desligamento tomam a mesma trava do banco (`lockPlatform`):
nenhuma conexão nasce depois de desligar. `PATCH /api/admin/settings` não grava essa chave.

**Revoga:** interruptor desligado, banimento, troca de senha, exclusão da conta, o próprio ou outro proprietário (`/admin/assistentes` lista as de todos). **Recusa
enquanto durar, sem revogar:** papel perdido e 2FA desligado; recuperados, a conexão volta a valer. Sem plano nem limite
de conexões. Auditoria com `actor_type = platform`.

`tests/db/mcp-platform.test.ts` percorre toda a API com esse principal e lê o SQL que cada rota da lista emite. Rota nova na
lista só com spec.

## Protocolo

`server.ts` cria um servidor por pedido, sem sessão, e registra o que `selectTools` devolve para a conexão relida agora.
Atende `initialize` (`2025-11-25`, resposta em SSE com um evento) e `server/discover` (`2026-07-28`, JSON). A validação da
entrada é a do núcleo, não a da biblioteca, para o erro sair em português e com a dica. Recusa e erro vão com `isError: true`.
`INSTRUCTIONS` precisa bastar nos 512 primeiros caracteres. Contrato: `tests/db/mcp-contract.test.ts`.

## Atividade dos assistentes

`GET /api/assistants/activity` (`assistant:manage`, só o owner) lista as chamadas do MCP em `tool_call`: ferramenta, tipo,
desfecho, quando, aplicativo e pessoa, por conexão e período. `<AssistantActivity connectionId?>`
(`src/components/assistants/assistant-activity.tsx`) fica na seção do owner de `/app/configuracoes/assistentes`; "Ver
atividade" numa conexão da equipe filtra por ela.

## Aplicativos

- **Documento (`MCP_ALLOWED_CLIENTS`):** o `client_id` é um endereço `https` cuja origem está na lista. A
  busca recusa IP não público e redirecionamento. Claude e ChatGPT.
- **Registro dinâmico (`MCP_DCR_ORIGINS`, vazio = 404):** o corpo é remontado e só entra retorno da lista. É
  a hipótese para o Grok.
- Tirar a origem da lista derruba as conexões dela no pedido seguinte.

## Limites

| Limite | Valor |
|---|---|
| Conexões por organização | `mcp_connections` do plano; conta `active` e `pending` de até 10 min, um por pessoa e aplicativo |
| Ferramentas por conexão | `MCP_RATE_PER_MIN` (120); pedidos HTTP, o triplo |
| Escritas por conexão | `MCP_RATE_WRITE_PER_MIN` (20), além do de cima; pedir o resumo e confirmar contam uma cada |
| `authorize` | 30/min por pessoa ou IP; aplicativo inédito, 5/min por IP e 10/min por origem |
| Metadados e registro | 60/min e 5/min por IP |

A edição vale com as duas travas ligadas, relidas a cada pedido: `mcp_tenant_setting.write_enabled` (o teto do owner) e
`mcp_connection.write_enabled` (a escolha no aceite). Desligar uma tira as ferramentas da lista, e um código já aberto não serve.
Revogar a conexão apaga as confirmações dela.

## Atualizar o Better Auth

Os pacotes `@better-auth/{mcp,oauth-provider,cimd,core,drizzle-adapter}` andam na versão exata do
`better-auth`. Ao subir:

1. Rode `tests/db/auth.test.ts`: rota nova do provedor reprova até ser classificada.
2. Compare o schema. `npx auth@<versão> generate` não enxerga `import.meta.glob`: passe por um arquivo de
   configuração temporário que some `authPlugins()` de `src/lib/mcp/auth.ts` aos plugins. Diferenças da
   casa: `timestamptz`, nomes de índice e `oauth_client_assertion.id` em texto (guarda o `jti`).
3. Rode `tests/db/mcp-*.test.ts`: cobrem o hash do refresh, a tolerância e os campos que `token-routes.ts` lê.

## Remover o módulo

`npm run check:module-removal -- mcp`. Saem a pasta, as telas e as linhas marcadas com `// módulo:mcp`.
Tabelas, principal, revogação, auditoria (`via`), limite do plano e LGPD são do núcleo e ficam.
