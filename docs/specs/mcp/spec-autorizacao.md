# SPEC: autorização, conexões e telas do MCP

- **Parte de:** `docs/specs/mcp/spec.md`
- **Origem:** NexWei `048` (fluxo em 11 passos, ajustes AJ-1 a AJ-12, duas revisões de segurança).
  Documentação oficial lida em 2026-12-24 (endereços em `spec-plano.md`, "Fontes").
- **Aviso:** o que está marcado **(M0)** vem de documentação ou do NexWei, que roda outra versão da
  biblioteca. Só vale depois de provado na versão instalada, na fase M0.

## O que os três aplicativos exigem

Resumo do que a documentação de cada um pede hoje. A tabela inteira, com a fonte de cada linha,
vai para `docs/guides/mcp-conexao.md`.

| | Claude | ChatGPT | Grok (grok.com) |
|---|---|---|---|
| Onde adiciona | Customize → Connectors → Add custom connector (web e desktop) | chatgpt.com/plugins → + → Add custom MCP server (só web) | grok.com/connectors → New Connector → Custom |
| Planos | Todos; o gratuito aceita um conector | Business, Enterprise e Edu na ajuda; Plus e Pro na tabela de preços (as fontes divergem) | "Todos" na página oficial; relatos dizem que exige plano pago |
| Em equipe | O Owner adiciona para a organização; cada pessoa conecta a própria conta | Só admin ou owner cria | O admin adiciona no console |
| Protocolo | `2026-07-28` quando o servidor responde `server/discover`; parte das conexões abre com `initialize` sem perguntar | As duas formas | Não documentado |
| Identificação do aplicativo | Documento de metadados (CIMD) se o servidor anunciar CIMD **e** o método `none`; senão, registro dinâmico (DCR) | CIMD preferido, com `private_key_jwt`; DCR como alternativa | Não documentado; os relatos são de DCR |
| Retorno da autorização | `https://claude.ai/api/mcp/auth_callback` | `https://chatgpt.com/connector_platform_oauth_redirect` (ou `…/connector/oauth/{id}`) | Não publicado e já mudou |
| Limites documentados | Resultado até ~150.000 caracteres; 240 s por chamada; nome até 64 | Nenhum; `instructions` com os 512 primeiros caracteres autossuficientes | Nenhum |
| Anotações | `title`, `readOnlyHint`, `destructiveHint` obrigatórios | Sem `readOnlyHint` a ferramenta é tratada como escrita e pede confirmação | Não documentado |

Requisitos comuns e onde a spec os atende:

| Requisito | Onde |
|---|---|
| Um endpoint `https`, estável, terminado em `/mcp`, sem redirecionamento, com IPv4 | `POST ${APP_URL}/api/mcp`; guia de deploy (o proxy não redireciona esse caminho) |
| Só `POST`, sem estado; `GET` e `DELETE` em 405 | D1 |
| As duas formas do protocolo no mesmo endpoint: `server/discover` rápido e `initialize` sem sessão | `createMcpHandler(fábrica, { legacy: "stateless", responseMode: "json", maxSubscriptions: 0 })`. **Nunca** `legacy: "reject"` (é o que o exemplo do Better Auth traz, e ele recusa os três aplicativos) |
| 401 com `WWW-Authenticate: Bearer resource_metadata="…"`, nunca 200 | "Cada pedido em `/api/mcp`" |
| Metadados do recurso (RFC 9728) na raiz, com `resource` igual ao endereço digitado | `/.well-known/oauth-protected-resource` e `/.well-known/oauth-protected-resource/api/mcp` |
| Metadados do servidor de autorização (RFC 8414) com `S256`, `iss` na resposta, CIMD e `none` | `/.well-known/oauth-authorization-server/api/auth` e o caminho dentro de `/api/auth` |
| `iss` idêntico ao emissor, caractere por caractere | Emissor `${APP_URL}/api/auth`, sem barra final; teste de contrato |
| `resource` no `authorize` e no `token`; `aud` do token igual ao endereço do MCP | "O token" |
| `offline_access` anunciado no servidor de autorização (não no recurso) e refresh com rotação | "O token" |
| `/token` como formulário, sem `Origin` | D26 |
| Tela de consentimento própria, com o aplicativo, o host do retorno e a organização | "Tela de autorização" |
| `title` e as três anotações em toda ferramenta; nome até 64; texto sempre em `content` | `spec-ferramentas.md` |
| Não depender de `resources`, `prompts`, elicitação, amostragem nem `list_changed` | D27 |

## Biblioteca e versões

| Pacote | Uso | Regra |
|---|---|---|
| `better-auth` | Já instalado (`1.7.18` no lock) | Sobe para a mesma versão exata dos pacotes abaixo, **no mínimo `1.7.27`** (a que deixa anunciar `none`; sem isso o Claude não usa CIMD) |
| `@better-auth/mcp` | O provedor OAuth para MCP (`mcp()`). Não registrar `oauthProvider()` junto | Versão exata, igual à do `better-auth` |
| `@better-auth/cimd` | Identificação por documento de metadados (`cimd()`), com o transporte de `@better-auth/cimd/node` | Idem |
| `jwt` (de `better-auth/plugins`) | Chaves e assinatura do token | `jwt({ disableSettingJwtHeader: true })` e `disabledPaths: ["/token"]` |
| `@modelcontextprotocol/server` | Protocolo (linha 2.x, atende `2026-07-28` e as revisões de 2025) | Só dentro de `src/lib/mcp/` |

Não entram: `@hono/mcp` (preso ao SDK 1.x, que para em `2025-11-25`), `@modelcontextprotocol/hono`
(o app Hono já existe; a rota chama `handler.fetch(c.req.raw, { authInfo })`), o plugin `bearer`
(D4), `oauthProviderClient()` no cliente de autenticação (a tela chama as três rotas por
`apiFetch`) e `requireMcpAuth` (a conferência é própria, porque relê a conexão e responde 503
quando as chaves faltam).

Instalar com `--save-exact` e prender `@better-auth/core` (o NexWei teve `ERESOLVE` sem isso).
Subir de versão é PR próprio, que refaz o roteiro de M0.

**Conferido na M0** (`m0-inventario.md`, "Versões"): `1.7.32` nos seis pacotes (os três acima mais
`@better-auth/core`, `@better-auth/oauth-provider` e `@better-auth/drizzle-adapter`), com
`overrides` do `typescript` de `@sveltejs/kit` e sem apagar o lock; `@modelcontextprotocol/server`
`2.6.0`.

Os plugins entram só na instância `auth`. O `portalAuth` não muda (D23): conta do portal não
autoriza assistente. Provado na M0: as duas instâncias no mesmo processo não se misturam (tabela
`jwks`, metadados, rotas).

Configuração do provedor (esqueleto; nomes de opção conferidos em M0):

```ts
mcp({
  loginPage: "/login",
  consentPage: "/autorizar-assistente",
  resource: `${APP_URL}/api/mcp`,
  scopes: ["mcp:read", "mcp:write", "mcp:delete", "offline_access"],   // `mcp:configure` entra em M8
  accessTokenExpiresIn: 60 * 60,
  refreshTokenExpiresIn: 30 * 24 * 60 * 60,
  codeExpiresIn: 10 * 60,
  rateLimit: { token: false, authorize: false },             // o limite é o do Bizu, por pessoa e por credencial
  postLogin: {
    page: "/autorizar-assistente",
    shouldRedirect: ({ user, session }) => noAcceptanceFor(user.id, session.id),   // sempre passa pela tela
    consentReferenceId: ({ user, session }) => acceptedTenant(user.id, session.id), // nunca activeOrganizationId
  },
  customAccessTokenClaims: ({ referenceId, user, session }) => connectionClaims(...), // tenant e conexão
  advertisedMetadata: { token_endpoint_auth_methods_supported: ["none", "private_key_jwt"] },
}),
cimd({
  fetchClientMetadataResource,                                // de @better-auth/cimd/node: IP público fixado, sem redirecionamento
  metadataProfile: "mcp-2026-07-28",
  isMetadataDocumentUrlAllowed: allowedClient,                // origem exata em MCP_ALLOWED_CLIENTS, antes de qualquer busca
  originBoundFields: ["redirect_uris", "post_logout_redirect_uris", "client_uri"],
}),
```

> **Proposta da M0 (espera o proprietário), no esqueleto acima:**
> - **A1:** `shouldRedirect: () => !acceptance.getStore()` (o aceite só existe dentro do `POST` do
>   botão), no lugar de `noAcceptanceFor(...)`.
> - **A2:** `consentReferenceId` devolve o **id da conexão**; `customAccessTokenClaims` recebe só
>   `referenceId`, `resources`, `scopes`, `user` e `metadata` (não recebe `session`) e lê `tenant` e
>   `conn` dela.
> - **A5:** `dpop: { signingAlgorithms: [] }`; a rota dos metadados omite o campo vazio.
> - **A6:** `grantTypes: ["authorization_code", "refresh_token"]`; sem isso a biblioteca anuncia
>   `client_credentials`.

## Aplicativos aceitos

Como cada aplicativo registra o cliente OAuth neste desenho, e por que o registro dinâmico (DCR)
fica desligado:

| Aplicativo | Como se registra aqui | Fonte oficial lida (2026-12-24) | Se ele só aceitasse DCR |
|---|---|---|---|
| Claude (web, desktop, celular) | **CIMD.** `client_id` = `https://claude.ai/oauth/mcp-oauth-client-metadata`; retorno `https://claude.ai/api/mcp/auth_callback`; cliente público (`none`) | `claude.com/docs/connectors/building/authentication.md`: o Claude usa CIMD quando o servidor anuncia `client_id_metadata_document_supported: true` **e** `none` em `token_endpoint_auth_methods_supported`; sem isso, cai para DCR e registra um cliente novo a cada conexão | Não é o caso: basta anunciar os dois campos. É por isso a versão mínima `1.7.27` (D29) |
| Claude Code | **CIMD.** `client_id` = `https://claude.ai/oauth/claude-code-client-metadata`; retorno em loopback, com a porta ignorada | A mesma página e `code.claude.com/docs/en/mcp.md` | Idem |
| ChatGPT (web) | **CIMD.** `client_id` = `https://chatgpt.com/oauth/client.json`; retorno `https://chatgpt.com/connector_platform_oauth_redirect`; autentica a troca por `private_key_jwt` | `developers.openai.com/plugins/build/auth.md`: "CIMD, dynamic client registration (DCR), predefined OAuth clients", com CIMD como preferido e "DCR is still supported" | Não é o caso. Se a troca falhar na versão escolhida (falha #10660 da biblioteca), a saída é trocar de versão, não ligar DCR |
| Grok (grok.com) | **Não se sabe.** Hipótese de trabalho: DCR, com retorno em `grok.com` | `docs.grok.com/grok/connectors` só diz "complete any required authentication". A página do Grok Bot (`docs.grok.com/grok-bot/mcp`, outro produto) cita OAuth 2.1 com PKCE, DCR e CIMD. O relato de DCR no grok.com é de terceiros | É o caso provável: ver abaixo (P6) |

Por que sem DCR por padrão: (1) o padrão MCP o depreciou na revisão `2026-07-28`
(`modelcontextprotocol.io/specification/2026-07-28/basic/authorization/client-registration`) e
recomenda CIMD; (2) a biblioteca "never enables DCR implicitly" (`better-auth.com/docs/plugins/oauth-provider`);
(3) com DCR aberto qualquer programa se cadastra, e a lista fechada do proprietário da plataforma
(RF-15) deixa de existir; (4) no DCR o Claude cria um cliente novo a cada conexão, e apagar um
desses registros derruba conexões vivas com `invalid_client` (pegadinha documentada pela OpenAI).

- **Padrão: só CIMD.** O `client_id` é o endereço `https` do documento do aplicativo, e a origem
  dele precisa estar em `MCP_ALLOWED_CLIENTS`. Para o piloto:
  `https://claude.ai,https://chatgpt.com`. O retorno (`redirect_uris`) fica preso à mesma origem do
  documento: o padrão da biblioteca deixa esse campo solto, e um documento de origem permitida
  poderia declarar retorno para outro site (NexWei, revisão da F1).
- **Retorno em loopback** (Claude Code e outros de linha de comando): aceito quando o documento é
  de origem permitida; a porta é ignorada. A tela avisa que o aplicativo roda no computador.
- **Registro dinâmico (DCR): desligado.** O padrão MCP o depreciou em `2026-07-28` e a biblioteca
  não o liga sozinha. Na tela do Claude, a pessoa escolhe "Claude's OAuth client (CIMD)", não
  "Automatic registration" (vai para o guia).
- **Grok é a exceção em aberto (P6 do PRD).** A página oficial só diz "conclua a autenticação
  exigida"; os relatos de quem opera servidores são de DCR, com retorno em `grok.com`. **(M0)**
  ligar um conector de teste e registrar o tráfego. Se o Grok só conectar por DCR, entra a
  variável `MCP_DCR_ORIGINS` (vazia por padrão): registro aceito sem sessão **só** quando todo
  `redirect_uri` é `https` e de origem da lista, como cliente público (`none`), com 5 registros por
  minuto por IP, e cliente registrado sem conexão apagado em 24 h. O que se perde: qualquer um
  registra um cliente com retorno em `grok.com`; o código só chega ao Grok e o PKCE o prende a quem
  começou, então o risco que sobra é o da tela de consentimento, que mostra "registrado
  automaticamente" e o host do retorno.
- **ChatGPT e `private_key_jwt`:** o documento do ChatGPT declara dois métodos de autenticação, e
  há uma falha aberta na biblioteca (`better-auth` #10660, com relato até a `1.7.29`) em que a
  troca do código responde `invalid_client`. O NexWei conecta o ChatGPT na `1.7.4`. **(M0)** provar
  na versão escolhida. Se falhar: prender a última versão em que passa, e não trocar CIMD por DCR
  (desligar o anúncio de CIMD joga o Claude também para DCR).

## Fluxo de autorização

```text
1. Aplicativo  POST /api/mcp sem token
               -> 401, WWW-Authenticate: Bearer resource_metadata=".../.well-known/oauth-protected-resource/api/mcp", scope="mcp:read"
2. Aplicativo  lê os metadados do recurso e do servidor de autorização
3. Aplicativo  GET /api/auth/oauth2/authorize (client_id = documento, PKCE S256, scope, resource, state)
               -> sem `scope` ou sem `resource` igual ao recurso: 400 (nunca redirecionamento)
               -> a biblioteca busca o documento uma vez e grava em oauth_client
4. Sem sessão  -> /login com o pedido assinado na consulta; a pessoa entra (e passa pelo 2FA)
               -> a tela de login retoma o pedido
5. Com sessão  -> /autorizar-assistente (sempre: não existe aprovação silenciosa)
6. Pessoa      escolhe a organização, o que o assistente pode e as áreas; aceita o termo; "Autorizar"
7. Tela        POST /api/me/assistants/authorization   (grava o aceite deste pedido, 10 min)
               POST /api/auth/oauth2/continue          ({ postLogin: true, oauth_query })
               POST /api/auth/oauth2/consent           ({ accept: true, scope, oauth_query })
               -> navega para o endereço devolvido (o retorno do aplicativo, com `code` e `iss`)
               (proposta A1 da M0, abaixo: um POST só)
8. Aplicativo  POST /api/auth/oauth2/token (formulário; code + code_verifier + resource)
               -> JWT de 1 h + refresh de 30 dias; a conexão passa a "ativa"; e-mail à pessoa
9. Aplicativo  POST /api/mcp com o token
```

Pontos que não são óbvios:

- **Passo 4, retomada.** `/login` e `/2fa` já carregam um destino por `next`
  (`safeNextPath`). O pedido do assistente chega assinado pela biblioteca; a tela o guarda e o
  devolve ao `authorize` depois do login e do 2FA. Não entra em `next` (que só aceita caminho
  interno): é um parâmetro próprio, validado pela assinatura. Nomes dos parâmetros na versão
  instalada: `m0-inventario.md`, "Retomada".
  > **Proposta da M0 (espera o proprietário), A3:** usar o próprio `next`, com o caminho interno
  > `/api/auth/oauth2/authorize?…` (pedido original, sem `prompt` nem `max_age`) e carga inteira da
  > página. Já atravessa login, 2FA e cadastro, e não depende da validade da assinatura.
- **Passo 3, o 400.** **Proposta da M0 (espera o proprietário), A8:** a rota do Bizu confere origem do `client_id`, `scope` e
  `resource` antes de entregar à biblioteca: garante o 400 sem redirecionar e não gasta busca externa.
- **Passo 5, sempre a tela.** `shouldRedirect` procura um aceite **deste** pedido (sessão + até 10
  minutos). Consentimento antigo não aprova pedido novo: renovar conexão mostra a tela de novo, com
  o que mudou. É também o que mantém a regra do projeto: o `GET` do `authorize` não concede nada;
  quem concede é o `POST` do botão.
  > **Proposta da M0 (espera o proprietário), A1:** a janela de 10 minutos **não cumpre** essa regra: um segundo `GET` dentro dela
  > emitiu código sem `POST` (linha 9 do inventário). No lugar, `POST
  > /api/me/assistants/authorization` grava a conexão `pending` e chama `continue` e `consent` em
  > processo, dentro de um `AsyncLocalStorage`; a resposta é `{ url }`. O `consent` usa a consulta
  > nova que o `continue` devolve. As duas rotas passam a 404 por fora.
- **Passo 7, a organização.** `consentReferenceId` devolve a organização do aceite, lida do banco.
  Nunca `session.activeOrganizationId`: a pessoa pode estar com outra organização aberta em outra
  aba, e a documentação da biblioteca avisa que a continuação "não prova que a escolha foi feita".
  > **Proposta da M0 (espera o proprietário), A2:** devolve o id da conexão `pending` recém-gravada, que já guarda a organização.
- **Recusar** chama `consent` com `accept: false`: o aplicativo recebe `access_denied`.
- **Sessão personificada não autoriza** (`blockWhileImpersonating` no passo 7).
- **Conta sem e-mail verificado ou com telefone pendente** cai nas telas de sempre antes do passo
  5: `requireAuth` do passo 7 é o mesmo.

## O token

- **Formato:** JWT assinado com as chaves de `jwks`, 1 hora. `iss` = `${APP_URL}/api/auth`;
  `aud` = `${APP_URL}/api/mcp`; `sub` = a pessoa; `azp` = o aplicativo; claims próprios `tenant` e
  `conn` (a conexão). Sem `resource` no pedido a biblioteca emitiria token opaco, que o MCP não
  aceita: por isso o 400 do passo 3.
- **Escopos:** `mcp:read`, `mcp:write` e `mcp:delete` (mais `mcp:configure` em M8) e
  `offline_access`. A conexão da plataforma só recebe `mcp:read`. Os metadados do recurso listam só os `mcp:*`. O `openid` não é ligado: com
  ele a `aud` vira lista e aparece um endpoint de dados da pessoa que ninguém precisa.
- **O escopo é teto, a conexão é a verdade.** O que a conexão pode fica em `mcp_connection`, relido
  a cada pedido. O token com `mcp:write` de uma conexão que perdeu a edição não edita.
- **Refresh:** 30 dias, com rotação. A biblioteca tolera a reapresentação por 30 s no `mcp()`
  (conferido na M0; fica em 30, porque com 0 uma repetição de rede derruba a conexão). Token de refresh revogado é **apagado**, nunca marcado: marcado
  e reapresentado, a biblioteca apaga a família inteira do par aplicativo + pessoa em **todas** as
  organizações (NexWei, revisão do conjunto).
  > **Proposta da M0 (espera o proprietário), A4:** a M0 confirmou esse alcance também para o refresh **trocado** e reapresentado depois
  > de 30 s, e viu duas de três renovações simultâneas falharem. A rota própria de `token` (1) põe em
  > fila as renovações do mesmo refresh e (2) quando ele já foi trocado e passou da tolerância, revoga
  > só a conexão dele e responde `invalid_grant`, sem chamar a biblioteca. Com réplicas, a fila é
  > trava no Postgres.
- **Não existe:** `client_credentials`, token de longa duração, chave de API, introspecção aberta.

### Cada pedido em `/api/mcp`

1. Sem `Authorization`, ou token malformado: 401 com `WWW-Authenticate` (passo 1 do fluxo).
2. `verifyToken`: assinatura pelas chaves locais (sem HTTP), `iss`, `aud` contém o recurso, `exp`,
   e os claims `sub`, `tenant`, `conn`, `azp`. Chaves indisponíveis: **503 com `Retry-After`**.
3. `currentConnection`: dentro de `withTenant(tenant do token)`, relê a conexão e confere tudo de
   novo: ativa; mesma pessoa e mesmo aplicativo do token; organização com o recurso ligado e sem
   suspensão; `hasFeature(tenant, "mcp")`; a origem do aplicativo ainda em `MCP_ALLOWED_CLIENTS`; a
   pessoa ainda é membro. Qualquer falha: 401 igual, sem dizer qual.
4. Escopo `mcp:read` presente; senão 403 `insufficient_scope`.
5. Limites da conexão (`spec-seguranca.md`).
6. Monta o `ToolPrincipal` e entrega ao protocolo. `last_used_at` da conexão é atualizado no
   máximo uma vez por minuto.

O tenant do token só é usado depois da assinatura conferida, e só para abrir o `withTenant` em que
a conexão é relida: se a conexão não é daquele tenant, a RLS não a mostra.

## Conexão da plataforma (D24, fase M7)

Decisão do proprietário (P2, 2026-12-24): a primeira versão já deixa o proprietário da plataforma
consultar o `/admin` pelo assistente. É uma conexão de outro tipo, com as travas abaixo.

| Trava | Como |
|---|---|
| Só consulta | A conexão só recebe `mcp:read` e só enxerga o conjunto `plataforma` (`spec-ferramentas.md`). `requirePlatform` nega ao principal todo método que não seja `GET`, e o despachante só chama as rotas da lista nominal `PLATFORM_READABLE` |
| Só o proprietário | `platformRole === "platform_owner"`. O `platform_support` não conecta nesta versão |
| 2FA obrigatório | `twoFactorEnabled` é exigido **sempre**, inclusive fora de produção (a regra da tela só exige em produção), no consentimento e de novo em cada pedido |
| Sem os clientes dos owners | Nenhuma rota da lista lê `customer`, contatos, conversas ou pessoas do portal; teste em `mcp-platform.test.ts` |
| Desligado por padrão | Além de `MCP_ENABLED`, um interruptor próprio em `platform_setting` (`mcp_platform_enabled`), ligado em `/admin/assistentes` pelo proprietário, com a senha (`confirmIdentity`) e o aceite do termo da plataforma |
| Nunca misturada | Na tela de autorização, "Plataforma (administração)" é uma opção separada das organizações, e só aparece para quem cumpre as linhas acima. A conexão nasce com `scope = 'platform'` e `tenant_id` nulo; não vê nenhuma ferramenta de organização, mesmo que a pessoa também seja membro de uma |

(Com a proposta A2 da M0, também aqui a referência é o id da conexão.)

O que muda no fluxo: `consentReferenceId` devolve a referência fixa `platform`; o token leva
`scope_kind: "platform"` e não leva `tenant`; `currentConnection` relê a conexão em
`withPlatformScope("mcp.connection")` e confere papel, 2FA, banimento e o interruptor; não há
feature de plano nem limite de conexões. A auditoria sai como as demais do `/admin`
(`actor_type: platform`), com `via` e `via_id`. Perder o papel ou desligar o 2FA recusa na chamada
seguinte; trocar a senha revoga, como em qualquer conexão.

LGPD: o que sai aqui são dados das contas da própria plataforma (nome e e-mail de owners e
equipes). A plataforma é a controladora desses dados, e é ela quem aceita o termo. O parágrafo de
`privacidade.md` sobre assistentes cobre também este caso.

## Dados

- [x] Novas tabelas: as dez abaixo (as oito do provedor, a configuração e a conexão), mais
      `tool_confirmation`, `tool_approval` e `tool_call` (`spec-ferramentas.md`)
- [x] Migration: `npm run db:generate` e `db:migrate`; as do provedor saem de `npx auth generate`
      e são conferidas à mão contra o `src/db/schema/oauth.ts`
- [x] `tenant_id`, `enableRLS()` e policy em `mcp_tenant_setting`; `mcp_connection` com
      `tenant_id` anulável e `scopedPolicy` (a conexão da plataforma não tem tenant)
- [x] Colunas novas: `audit_log.via`, `audit_log.via_id`; chave `mcp_connections` em
      `plan.limits` e `mcp` em `plan.features` (seed)

**Do provedor** (`src/db/schema/oauth.ts`), sem `tenant_id` e sem RLS, como `session` e `account`:
são da instância de autenticação, lidas só pelo adaptador do Better Auth.

| Tabela | Guarda |
|---|---|
| `jwks` | Chaves de assinatura (a privada cifrada com `BETTER_AUTH_SECRET`) |
| `oauth_client` | Aplicativos conhecidos (um por documento) |
| `oauth_resource`, `oauth_client_resource` | O recurso `/api/mcp` e quais aplicativos o pedem |
| `oauth_consent` | Consentimento, com `reference_id` = tenant (proposta A2 da M0: = conexão) |
| `oauth_refresh_token` | Refresh (hash), com `reference_id` = tenant (proposta A2 da M0: = conexão) |
| `oauth_access_token` | Só tokens opacos: fica vazia |
| `oauth_client_assertion` | Antirrepetição de `private_key_jwt` (ChatGPT) |

**Do módulo** (`src/db/schema/mcp.ts`):

`mcp_tenant_setting` (uma linha por tenant, RLS por `tenant_id`):

| Coluna | Tipo | Significado |
|---|---|---|
| `tenant_id` | PK, FK | – |
| `enabled` | boolean, `false` | O owner ligou |
| `write_enabled` | boolean, `false` | Teto: assistentes podem criar e editar |
| `delete_enabled` | boolean, `false` | Teto: assistentes podem **pedir** exclusão (quem exclui é a pessoa, na tela). Ligar pede a senha do owner |
| `sets` | `text[]`, vazio | Teto: áreas liberadas além do `basico` |
| `personal_data_enabled` | boolean, `false` | Interruptor dos conjuntos com dado pessoal de terceiros |
| `terms_version`, `terms_accepted_by`, `terms_accepted_at` | – | Aceite do owner |
| `updated_by`, `updated_at` | – | – |

`mcp_connection` (`scopedPolicy`: linha de tenant ou de plataforma, como `file`):

| Coluna | Tipo | Significado |
|---|---|---|
| `id` | PK | Vai no token como `conn` |
| `scope` | `tenant`, `platform` | `CHECK`: `tenant_id` preenchido se e só se `scope = 'tenant'` |
| `tenant_id`, `user_id` | FK | A organização (nula na conexão da plataforma) e a pessoa |
| `client_id` | text | O aplicativo (`oauth_client`) |
| `app_name`, `app_origin` | text | Nome mostrado e origem conferida (o nome é declarado pelo aplicativo; a origem, não) |
| `write_enabled`, `delete_enabled`, `sets` | – | O que a pessoa marcou, dentro do teto. Na plataforma: tudo `false` e `sets = {plataforma}` |
| `terms_version`, `terms_accepted_at` | – | Aceite da pessoa |
| `status` | `pending`, `active`, `revoked` | `pending` é o aceite do passo 7, antes do token |
| `request_session_id`, `request_at` | – | Prendem o aceite à sessão e aos 10 minutos |
| `revoked_at`, `revoked_by`, `revoked_reason` | – | `user`, `owner`, `platform`, `app`, `password`, `member_removed`, `account_deleted`, `replaced` |
| `last_used_at`, `created_at` | – | – |

`platform_setting` ganha `mcp_platform_enabled`, `mcp_platform_terms_version` e quem aceitou.

Índice único parcial em (`scope`, `tenant_id`, `user_id`, `client_id`) onde `status <> 'revoked'`
(com `NULLS NOT DISTINCT`): uma conexão por pessoa, aplicativo e organização (ou plataforma); a segunda autorização substitui a primeira
(`replaced`). O efetivo de cada pedido é a interseção de conexão, teto da organização e escopo do
token.

> **Proposta da M0 (espera o proprietário), A7:** o índice vale só onde `status = 'active'`, a troca pela anterior acontece quando o
> código é trocado, e `pending` com mais de 10 minutos é apagada pelo `maintenance.prune`. Com
> `status <> 'revoked'`, reconectar esbarra na conexão ainda ativa. Com A1, `request_session_id` e
> `request_at` deixam de ser necessárias (`created_at` basta).

Leituras que cruzam tenants (a lista do `/admin`, revogar tudo de uma pessoa que trocou a senha)
usam `withPlatformScope("mcp.<motivo>", …)`, como as demais do projeto.

## API

**Públicas, antes do `csrfGuard`** (`McpModule.publicRoutes`):

| Método | Caminho | Observação |
|---|---|---|
| POST | `/api/mcp` | `GET` e `DELETE`: 405 |
| GET | `/.well-known/oauth-protected-resource`, `/.well-known/oauth-protected-resource/api/mcp` | 60/min por IP |
| GET | `/.well-known/oauth-authorization-server/api/auth` | Montado na raiz do Hono, chamando `auth.handler` (provado na M0) |
| POST | `/api/auth/oauth2/token`, `/api/auth/oauth2/revoke` | Formulário; `Cookie` removido antes de entregar à biblioteca. Proposta A4 da M0: a rota também marca a conexão `active` (e manda o e-mail) e revoga a conexão no `revoke` |

**Do provedor, pelo `auth.handler` de sempre:** `GET /api/auth/oauth2/authorize`,
`POST /api/auth/oauth2/continue`, `POST /api/auth/oauth2/consent`, `GET /api/auth/jwks` e os
metadados dentro de `/api/auth`. Todo o resto do plugin responde 404 (`spec-seguranca.md`). Com a
proposta A1 da M0, `continue` e `consent` também.

**Gestão** (`McpModule.appRoutes`), todas com `Cache-Control: no-store`:

| Método | Caminho | Guardas | Entrada (Zod) | Saída |
|---|---|---|---|---|
| GET | `/api/me/assistants/authorization` | `requireAuth` | o pedido assinado | Aplicativo (nome, host do documento, host do retorno, se é loopback ou registro automático), organizações em que a pessoa pode conectar com o teto de cada uma, a opção "Plataforma" quando a pessoa cumpre as travas da conexão da plataforma, termo vigente |
| POST | `/api/me/assistants/authorization` | `requireAuth`, `sameOrigin`, `blockWhileImpersonating` | pedido assinado, `scope` (`tenant` ou `platform`), `tenantId` (ausente na plataforma), `writeEnabled`, `deleteEnabled`, `sets`, `termsVersion` | 204. Confere de novo, no tenant escolhido: membro, `assistant:connect`, recurso ligado, feature, teto (edição, exclusão e áreas), limite `mcp_connections`. Com `scope: platform`: papel, 2FA e interruptor da plataforma; `writeEnabled` e `deleteEnabled` recusados |
| GET | `/api/me/assistants/connections` | `requireAuth`, `requireTenant`, `assistant:connect` | – | As conexões da pessoa na organização ativa, e o endereço do MCP |
| DELETE | `/api/me/assistants/connections/:id` | idem | – | 204 |
| GET | `/api/me/assistants/approvals` | `requireAuth`, `requireTenant`, `assistant:connect` | – | Pedidos de exclusão pendentes **da pessoa**: aplicativo, ferramenta, e o registro lido agora (nome e impacto). Alimenta o contador do menu |
| POST | `/api/me/assistants/approvals/:id/approve` | idem, `sameOrigin`, `blockWhileImpersonating`; **recusa o principal** | – | Consome o pedido e executa a rota de exclusão em processo, com a sessão do próprio pedido (`spec-ferramentas.md`, "Exclusão") |
| POST | `/api/me/assistants/approvals/:id/refuse` | idem | – | 204 |
| GET | `/api/assistants/settings` | `requireTenant`, `assistant:manage` | – | Configuração, conjuntos disponíveis, termo, situação do plano |
| PUT | `/api/assistants/settings` | idem, `blockWhileImpersonating`, `confirmIdentity` ao ligar, ao ligar dado pessoal e ao ligar a exclusão | `assistantSettingsSchema` | Configuração. Desligar revoga todas as conexões; baixar o teto vale na chamada seguinte |
| GET | `/api/assistants/connections` | `assistant:manage` | página | Conexões de toda a organização (pessoa, aplicativo, o que pode, último uso) |
| DELETE | `/api/assistants/connections/:id` | `assistant:manage` | – | 204 |
| GET | `/api/assistants/activity` | `assistant:manage` | conexão, período, página | Linhas de `tool_call`: ferramenta, categoria, desfecho, quando. Sem conteúdo |
| GET | `/api/admin/assistants` | `requirePlatform` | página, busca | Estado da instalação, aplicativos aceitos e conhecidos, conexões por organização |
| DELETE | `/api/admin/assistants/connections/:id` | `requirePlatform` | – | 204 (`reason: platform`) |
| PUT | `/api/admin/assistants/platform` | `requirePlatform(["platform_owner"])`, `confirmIdentity` ao ligar | `enabled`, `termsVersion` | Liga ou desliga a conexão da plataforma. Desligar revoga as que existem |

Schemas em `src/lib/schemas/assistants.ts`, compartilhados com as telas. `/api/me` ganha
`modules.mcp: boolean`, que é o que mostra ou esconde o item de menu.

A primeira rota não usa `requireTenant` de propósito: a pessoa ainda está escolhendo a
organização. Ela lista as organizações da pessoa (como o seletor de organização já faz) e lê a
configuração de cada uma em `withTenant` próprio. Organização em que a pessoa não pode conectar
não aparece, e o motivo não é informado.

## Permissões

- Recurso novo em `src/lib/auth/permissions.ts`: `assistant: ["connect", "manage"]`.
- `manage` entra em `reservedPermissions`: só o owner. Ligar o recurso expõe os dados da
  organização a um fornecedor externo, e é o owner quem responde por isso.
- `connect`: owner, admin e membro nos papéis padrão. Papel personalizado escolhe. Quem conecta só
  dá ao assistente o que já tem.
- O assistente **nunca** recebe `assistant:*`: nenhuma ferramenta toca a configuração do próprio
  MCP (D13), e as rotas de gestão estão na lista negra do despachante.

## Plano

- `hasFeature(tenantId, "mcp")` (`src/lib/billing/features.ts`, novo): lido ao ligar, ao autorizar
  e em cada pedido. Plano que perde a feature **suspende** as conexões (recusa enquanto durar); não
  revoga, para que voltar ao plano não obrigue todos a reconectar.
- Limite `mcp_connections`: conexões ativas da organização, conferido no aceite dentro de
  `withinLimit` (a trava contra corrida da Q1). Substituir a própria conexão não conta duas vezes.
- Seed: os três planos trazem a feature; limites 2, 10 e ilimitado (`null`).
- `/app/assinatura` mostra o uso de conexões junto dos outros limites.

## Revogação

`revokeConnections(filter, reason)` faz, por conexão: marca `revoked`; **apaga** os refresh tokens
e o consentimento do trio aplicativo + pessoa + tenant; grava `mcp.connection_revoked`. O token de
acesso ainda vale até 1 h no papel, mas a conexão é relida a cada pedido: a chamada seguinte já é
recusada.

| Gatilho | Onde | Alcance |
|---|---|---|
| A pessoa revoga | `DELETE /api/me/assistants/connections/:id` | Aquela |
| O owner revoga ou desliga o recurso | `/api/assistants/*` | Uma ou todas da organização |
| O proprietário da plataforma revoga | `/api/admin/assistants/*` | Uma |
| O aplicativo desconecta | `POST /oauth2/revoke` (não há gancho; pela rota própria, proposta A4 da M0) | Aquela (`app`) |
| Troca ou redefinição de senha | `onPasswordReset` e a troca em `src/lib/auth/server.ts` | Todas da pessoa, em todas as organizações |
| Pessoa removida ou saiu da organização | `src/lib/tenant/team.ts` | As dela naquela organização |
| Pessoa banida pela plataforma | `src/lib/admin/people.ts` | Todas da pessoa |
| O proprietário desliga a conexão da plataforma | `PUT /api/admin/assistants/platform` | Todas as da plataforma |
| Pessoa anonimizada | `lgpd.delete` | Todas, e as linhas são apagadas |
| Organização excluída | exclusão da organização | Todas, e as linhas são apagadas |

Sem revogar (recusa enquanto durar): organização suspensa ou em `read_only` (leitura segue, como
na tela), plano sem a feature, aplicativo tirado de `MCP_ALLOWED_CLIENTS`, `MCP_ENABLED` desligado; na conexão da plataforma,
perder o papel de `platform_owner` ou desligar o 2FA.

## Telas

| Tela | Área | Estados |
|---|---|---|
| `/autorizar-assistente` | Auth standalone, sem `loader` nem `action` | carregando, pedido inválido ou vencido, nenhuma organização disponível, formulário, autorizando, erro |
| `/app/configuracoes/assistentes` | `/app` | recurso desligado na instalação (a tela não existe), desligado na organização, sem o recurso no plano, ligado; lista vazia, com conexões, erro |
| `/admin/assistentes` | `/admin` | desligado na instalação, ligado sem aplicativos aceitos, ligado |

**Tela de autorização.** Mostra, nesta ordem: o nome do aplicativo e, logo abaixo, o **host** do
documento e do retorno (o nome é declarado pelo aplicativo; o host é o que foi conferido); a
organização (seletor, sem pré-seleção quando há mais de uma); "O que o assistente poderá fazer",
com **Consultar** marcado e fixo e **Criar e editar** e **Pedir exclusão (você aprova cada uma no Bizu)** desmarcados (cada um só
aparece se o teto permite);
as áreas, desmarcadas, com a etiqueta "contém dados de clientes" nas que têm; o termo, com caixa
de aceite; **Autorizar** e **Recusar**. Avisos fixos: o que sai vai para o fornecedor do
aplicativo; o assistente age em seu nome; dá para revogar a qualquer momento. Retorno em loopback
e registro automático ganham aviso próprio.

**`/app/configuracoes/assistentes`.** "Minhas conexões" (quem tem `connect`): o endereço do MCP
com botão de copiar, o link do guia, a lista e o botão de revogar. "Aprovações": os pedidos de
exclusão da pessoa, um por vez, com o registro e o impacto lidos na hora, **Excluir** e
**Recusar**; o item de menu mostra o contador. "Organização" (só `manage`):
ligar e desligar, termo, teto (editar, pedir exclusão, áreas), interruptor de dados de clientes, conexões de toda
a equipe e a atividade por conexão.

**`/admin/assistentes`.** Leitura do que vem do ambiente (ligado, aplicativos aceitos: muda só por
variável e novo deploy), conexões por organização com revogar, aplicativos conhecidos. Para o
`platform_owner`: o interruptor da conexão da plataforma, o termo, as próprias conexões e o aviso
de que elas só consultam.

Componentes em `src/components/assistants/`; páginas em `src/pages/` com TanStack Query e
`apiFetch`. Texto do termo importado de `src/lib/mcp/terms.ts`.

## E-mail

Modelo `assistant-connected`, pela fila `email.send`, quando a conexão vira `active`: aplicativo,
organização, data e o link para "Minhas conexões". Sem dado da chamada. Falha de envio não desfaz
a conexão.

## O guia de conexão (`docs/guides/mcp-conexao.md`)

1. Para quem publica: as variáveis, o que `APP_URL` precisa ser, o proxy (sem redirecionar
   `/api/mcp` nem `/.well-known`, IPv4, faixas de saída da Anthropic e da OpenAI liberadas no
   WAF, sem usar IP como controle), como ligar e como desligar tudo.
2. Para o owner: ligar, termo, teto, dados de clientes, revogar.
3. Passo a passo por aplicativo, com data de conferência: Claude (web e desktop, Claude Code),
   ChatGPT, Grok. Com as diferenças da tabela do início e as pegadinhas: escolher CIMD no Claude;
   o pedido do ChatGPT aparece como "Codex" no desktop; no ChatGPT a lista de ferramentas só
   atualiza com "Refresh"; não preencher ID e segredo de cliente.
4. O que o assistente faz e o que nunca faz.
5. Problemas comuns: 401 em laço (o `resource` não bate com o endereço digitado), `invalid_client`
   no ChatGPT, conexão que some depois de trocar a senha.
6. O aviso jurídico da LGPD.
