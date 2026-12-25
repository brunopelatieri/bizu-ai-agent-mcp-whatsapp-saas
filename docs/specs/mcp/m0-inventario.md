# M0: inventário e provas da fase zero do MCP

- **Parte de:** `spec-plano.md` ("O que M0 precisa provar"), `spec-autorizacao.md`
- **Data:** 2026-12-24. **Estado:** parte local concluída; as linhas 3, 4, 5 e 16 esperam o teste
  do proprietário com os aplicativos reais ("Roteiro do teste").
- **Protótipo:** branch local `proto/m0` (commit `2170cc9`), worktree `.claude/worktrees/proto-m0`.
  Não é mesclado nem enviado, e só é apagado depois do teste do proprietário.
- **As mudanças de desenho A1 a A8 foram aprovadas pelo proprietário** em 2026-12-24 e já estão no
  texto da spec.

## Veredictos

"Local" é prova por cliente OAuth roteirizado, teste descartável ou servidor compilado em
`localhost`. Os testes citados são `tests/db/proto-m0-a.test.ts` (14) e `proto-m0-b.test.ts` (13),
no `proto/m0`: 27 de 27 passam. Nenhuma evidência traz token, código ou cookie.

| # | Pergunta | Veredicto | Evidência |
|---|---|---|---|
| 1 | Versão exata que instala junto e passa os testes de auth | **Provado: `1.7.32`**, com seis pacotes presos e um `overrides` | "Versões". 18 arquivos de testes de auth: 1.042 de 1.042 só com a troca de versão. Com os plugins ligados, 1.041; o que falha é o esperado (linha 12) |
| 2 | `auth` com `mcp()` e `portalAuth` sem: isoladas? | **Provado** | No `portalAuth`, `jwks`, `oauth2/authorize`, `oauth2/token`, `token` e os metadados dão 404, e as tabelas são as seis de sempre. O `auth` ganha 33 rotas |
| 3 | Claude conecta por CIMD com `none` e renova | **Local provado; aplicativo real espera o proprietário** | Com o documento real do Claude: autorização, troca 200, `tools/list` 200, renovação 200 com rotação e a mesma conexão. Claude Code: 200 com retorno em `localhost` e porta qualquer. Sair do Bizu não derruba a renovação |
| 4 | ChatGPT conecta por CIMD com `private_key_jwt` (#10660) | **Local provado; aplicativo real espera o proprietário** | Com chave própria no lugar da dele: troca e renovação 200, com audiência igual ao endpoint de token ou ao emissor; asserção repetida 400; sem asserção, 400 `invalid_client`. Com o documento real chega à tela e a troca sem a chave é recusada, como deve |
| 5 | Como o Grok se identifica | **Não deu para provar: espera o proprietário** | Não há documento em `grok.com/oauth/client.json` nem em `/.well-known/oauth-client` (404). O caminho por DCR foi simulado com o retorno relatado: registro 201, tela, troca 200, `tools/list` 200; outra origem, 400 |
| 6 | Metadados na raiz com Hono e `resource` certo | **Provado** | Os três endereços dão 200 chamando `auth.handler`, sem rota que monte JSON à mão. `resource` = `${APP_URL}/api/mcp`, `issuer` = `${APP_URL}/api/auth`, também com `APP_URL` `https` atrás de proxy simulado. `offline_access` só no servidor de autorização |
| 7 | `token` e `revoke` antes do `csrfGuard`, sem `Cookie` | **Provado** | 200 sem `Origin`, sem `Set-Cookie`, `no-store`, mesmo quando o pedido traz cookie. Formulário sem `Origin` em outra rota continua 403 |
| 8 | Retomada depois do login e do 2FA | **Provado, com caminho mais simples (A3)** | Parâmetros em "Retomada". Feito também no navegador: login, 2FA, tela, **Autorizar**, retorno com `code`, `state` e `iss` |
| 9 | Sempre a tela; o `GET` nunca concede | **Não vale como escrito, e a spec muda assim: A1** | Com o `shouldRedirect` da spec (aceite na sessão por até 10 min), um segundo `GET authorize` devolveu `code` sem nenhum `POST`. Com A1, nenhum `GET` concede: nem com consentimento gravado, nem com conexão ativa, nem com `prompt=none` (`interaction_required`) |
| 10 | `customAccessTokenClaims` recebe o necessário | **Não vale como escrito, e a spec muda assim: A2** | Recebe `metadata`, `referenceId`, `resources`, `scopes` e `user`; **não** recebe a sessão nem o aplicativo (`oauth-provider/dist/authorize-CLD6hoUb.mjs:425`). Com `referenceId` = conexão, os claims saem certos |
| 11 | Há gancho no `revoke` e na troca do código? | **Não há; a rota própria resolve (A4)** | Rota do Hono em volta de `token` marca `active` e tem o ponto do e-mail; em volta de `revoke`, derruba só aquela conexão. Aplicativo errado: 200 sem efeito. Chamada seguinte: 401 |
| 12 | Lista completa de rotas do plugin | **Provado** | "Rotas do provedor". O teste que já existe em `tests/db/auth.test.ts` ("toda rota do plugin admin está classificada") **falha** com as nove rotas novas em `/admin/oauth2/*`: é o alarme funcionando, e a M1a as classifica |
| 13 | Tolerância de 30 s no refresh; dá para reduzir? | **Provado, com dois riscos novos (A4)** | Padrão 30 s (`mcp/dist`), configurável até 0. Com 0, a segunda apresentação imediata apaga o refresh e a pessoa tem de reconectar: **manter 30**. Riscos em "Renovação" |
| 14 | Anuncia `dpop`? Aceita token preso como `Bearer`? | **Anuncia; não aceita (A5)** | Os dois metadados anunciam cinco algoritmos. Token com `cnf` apresentado como `Bearer`: 401 na conferência própria e no `requireMcpAuth`. Sobra um laço de 401 para quem escolher DPoP, que A5 evita |
| 15 | `server/discover` e `initialize` no mesmo endpoint, sem o adaptador | **Provado** | Cliente oficial `@modelcontextprotocol/client` 2.6.0 nos modos antigo (`2025-11-25`), automático e fixo em `2026-07-28`: lista e chamada 200, sem `mcp-session-id` |
| 16 | Teto de 5.000 tokens no ChatGPT | **Não deu para provar: espera o proprietário** | Só o aplicativo real responde. `--pesada` liga uma ferramenta com lista de 24 KB (cerca de 6 mil tokens) |
| 17 | Inspector fala `2026-07-28` com token pronto | **Provado** | Inspector 2.20.0 com `--header "Authorization: Bearer …"`: antigo por padrão, `2026-07-28` com `--protocol-era modern`. Lista e chamada 200 nas duas formas |

## Versões

| Pacote | Versão exata |
|---|---|
| `better-auth`, `@better-auth/core`, `@better-auth/drizzle-adapter`, `@better-auth/oauth-provider`, `@better-auth/mcp`, `@better-auth/cimd` | `1.7.32` (hoje no lock: `better-auth` `1.7.18`) |
| `@modelcontextprotocol/server` | `2.6.0` |
| Só para verificação, fora do produto: `@modelcontextprotocol/client`, `@modelcontextprotocol/inspector` | `2.6.0`, `2.20.0` |

- **Precisa de `overrides`.** Sem ele, `ERESOLVE`: o par opcional `@sveltejs/kit` de `better-auth`
  pede `typescript ^6 || ^7.1.0`, e o lock tem `7.0.2`.
  `"overrides": { "better-auth": { "@sveltejs/kit": { "typescript": "$typescript" } } }`.
- **Não apagar o lock** para resolver conflito: a árvore refeita traz duas cópias de `better-call`.
- **`1.7.32` saiu em 2026-12-23**, um dia antes desta prova. Se o proprietário preferir uma versão
  com mais tempo de uso, a `1.7.31` é a anterior; os testes com os aplicativos teriam de usar ela.
- **Não subir para a linha 1.8 sem refazer a M0** (`better-auth` #12703 mexe na audiência da asserção do ChatGPT).
- No protótipo: `typecheck` e `build` passam; `lint` sem erro; `npm test` com 1.613 de 1.615, e as
  duas que falharam (leitura de `.xlsx`) foram tempo esgotado com a máquina cheia: isoladas, 34 de 34.

## O que mudou na spec (aprovado em 2026-12-24)

O trecho antigo foi substituído; o código (A1 a A8) aparece no lugar novo.

| # | Mudança | Por quê | Onde |
|---|---|---|---|
| A1 | **Um só `POST` autoriza.** `POST /api/me/assistants/authorization` grava o aceite e chama `continue` e `consent` dentro do processo; os dois saem da lista positiva (404 direto). O aceite vale só durante esse `POST` (`AsyncLocalStorage`), não por 10 minutos | Linha 9: a janela de 10 minutos deixa um `GET` conceder, contra a regra do projeto. Também acaba a troca de aceite entre duas abas | `spec-autorizacao.md`, "Fluxo de autorização" e "API"; `spec-seguranca.md`, lista positiva |
| A2 | **`reference_id` guarda a conexão, não o tenant.** O token tira `tenant` e `conn` dela | Linha 10: é o único dado do aceite que chega ao token. Revogar passa a apagar por uma chave só, e a conexão da plataforma dispensa a referência fixa `platform` | "O token", "Dados", "Conexão da plataforma" |
| A3 | **Retomar pelo próprio `next`**, com o caminho interno `/api/auth/oauth2/authorize?…`, sem `prompt` nem `max_age` | Linha 8: o login do Bizu descarta o campo da biblioteca, e o `next` já atravessa login, 2FA e cadastro. `prompt=login` com sessão aberta volta sempre ao login | "Fluxo", passo 4 |
| A4 | **Rotas próprias em volta de `token` e `revoke`** fazem quatro coisas: marcar `active` e mandar o e-mail; revogar a conexão; pôr em fila as renovações do mesmo refresh; conter o refresh antigo reapresentado | Linhas 11 e 13 | "O token", "Revogação" |
| A5 | **DPoP desligado:** `dpop: { signingAlgorithms: [] }`, e o campo vazio omitido dos metadados | Linha 14: o Bizu não confere a prova, então não deve oferecer | Esqueleto; `spec-seguranca.md` |
| A6 | **`grantTypes: ["authorization_code", "refresh_token"]` fixo** | Sem isso a biblioteca anuncia `client_credentials`, que a spec diz não existir | Esqueleto |
| A7 | **Índice único só para `status = 'active'`**, e `pending` com mais de 10 minutos apagada pelo `maintenance.prune` | Com `status <> 'revoked'`, reconectar esbarra na conexão ativa: ou o aceite falha, ou a antiga cai antes de o aplicativo trocar o código | "Dados" |
| A8 | **Conferir `client_id`, `scope` e `resource` do `authorize` na rota do Bizu**, antes da biblioteca | É o que garante o 400 sem redirecionar do passo 3, e recusa aplicativo fora da lista sem gastar busca externa | "Fluxo", passo 3 |

Correções de fato, sem mudar desenho: versões e `overrides`, nomes dos parâmetros, `initialize`
em SSE (abaixo) e o Inspector em `spec-plano.md`.

### Aviso para a M1a

- **Plugins condicionais** (`MCP_ENABLED`): `...(ligado ? plugins() : [])` faz a sessão perder
  `impersonatedBy` e `activeOrganizationId` no TypeScript. Passa com
  `([] as unknown as ReturnType<typeof plugins>)` no ramo desligado.
- **`initialize` responde em `text/event-stream`** (um evento) mesmo com `responseMode: "json"`, e
  `Accept` só com `application/json` recebe 406. O teste de contrato precisa ler `data:`. Em
  `2026-07-28` a resposta é JSON.
- **O `consent` usa a consulta nova devolvida pelo `continue`** (traz `ba_pl`). Fora de navegação, o
  `authorize` responde JSON com `url`, não 302.
- **`revoke` de token de acesso** dá 400 `unsupported_token_type`, e de token desconhecido, 400 (a RFC 7009
  pede 200). Dá para normalizar na rota.
- **`introspection_endpoint` e `backchannel_logout_*`** seguem nos metadados, com a rota em 404.

## Detalhes das provas

### Retomada (linha 8)

O `authorize` sem sessão vai a `/login` com `response_type`, `redirect_uri`, `scope`, `state`,
`client_id`, `code_challenge`, `code_challenge_method`, `resource`, `exp`, `ba_iat`, `ba_param`
(repetido, um por parâmetro assinado) e `sig`. Depois do `continue` aparece também `ba_pl`.
Consulta adulterada ou vencida: 400. `verifyOAuthQueryParams` é exportado por
`@better-auth/oauth-provider`. A biblioteca retoma sozinha se `oauth_query` for no corpo do login,
mas o `throttledSignIn` do Bizu não o repassa.

### Claims do token (linha 10)

`aud`, `azp`, `client_id`, `conn`, `exp`, `iat`, `iss`, `jti`, `scope`, `sid`, `sub`, `tenant`;
assinatura EdDSA; 3.600 s; tipo `Bearer`. Token opaco nunca saiu.

### Rotas do provedor (linha 12)

- **Ficam abertas:** `GET /jwks`, `GET /oauth2/authorize`, `POST /oauth2/token`,
  `POST /oauth2/revoke` e os três metadados na raiz (com A1, `continue` e `consent` fecham).
- **Fecham (404):** `GET /token`; `/oauth2/`: `introspect`, `userinfo`, `end-session`,
  `end-session/confirm`, `register`, `create-client`, `get-client`, `get-clients`, `public-client`,
  `public-client-prelogin`, `update-client`, `client/rotate-secret`, `client/rotate-keys`,
  `delete-client`, `get-consent`, `get-consents`, `update-consent`, `delete-consent`.
- **Só no servidor, a classificar em `auth.test.ts`:** `/admin/oauth2/create-client`,
  `/admin/oauth2/update-client` e as de `/admin/oauth2/resources` (nove entradas ao todo); e as
  duas `/.well-known/*` da biblioteca.

### Renovação (linha 13)

| Situação | Sem A4 | Com A4 |
|---|---|---|
| Mesmo refresh, um depois do outro, em até 30 s | A mesma resposta | Igual |
| Três renovações ao mesmo tempo | Uma 200 e duas 400 `invalid_grant` (3 de 3 rodadas) | As três 200, com o mesmo token (3 de 3) |
| Refresh já trocado, reapresentado depois de 30 s | A biblioteca apaga os refresh daquele aplicativo e pessoa em **todas** as organizações (`authorize-CLD6hoUb.mjs:1795`): a outra organização passa a 400 | Só a conexão reapresentada cai; a outra segue em 200 |
| Refresh apagado, reapresentado | 400, sem afetar ninguém | Igual |

A fila provada vale para um processo. Com réplicas, a M1a precisa de trava no Postgres
(`pg_advisory_xact_lock` sobre o hash do refresh); isso **não foi testado**.

## Roteiro do teste com os três aplicativos (aguardando o proprietário)

Leva cerca de 30 minutos, mais uma volta depois de 1 hora. Precisa do Docker aberto. Enquanto o
túnel estiver no ar, o protótipo fica público: use **só dados inventados** e uma senha que não use
em outro lugar.

**1. Túnel.** O `ngrok` já está instalado e configurado neste computador. Deixe esta janela aberta
e copie o endereço `https://…` da linha "Forwarding". O `--inspect=false` evita que o ngrok guarde
os tokens na tela dele.

```powershell
ngrok http 6173 --inspect=false
```

**2. Protótipo.** Em outra janela, na pasta do repositório principal:

```powershell
Set-Location .claude\worktrees\proto-m0
```

```powershell
node scripts/proto-m0.mjs https://COLE-O-ENDERECO-DO-TUNEL
```

Espere "Server started on port 6173". O script sobe o Postgres próprio (porta 15460), cria o
`.env.local`, compila e serve. O banco de desenvolvimento não é tocado. Se o worktree tiver sido
apagado, refaça-o com `git worktree add .claude/worktrees/proto-m0 proto/m0` e `npm ci` dentro dele.

**3. Conta de teste.** No navegador, abra `https://…/cadastro` (o ngrok mostra um aviso na primeira
visita: clique em **Visit Site**), crie a conta e a organização "Clínica Teste". Opcional: ligue o
2FA no perfil, para ver a retomada.

**4. Claude** (`https://claude.ai/customize/connectors`; no plano Free cabe um conector próprio)

1. **Add** → **Add custom connector**. Endereço: `https://…/api/mcp`. Não preencha ID nem segredo.
   Se perguntar o tipo de cliente, escolha **Claude's OAuth client (CIMD)**.
2. **Connect**. Observe: a tela do Bizu mostra "Claude (claude.ai)" e "Retorno: claude.ai"?
   Escolha a organização e clique em **Autorizar**.
3. Em uma conversa: "Use o conector e me diga o contexto da conexão". Deve responder "Clínica Teste".
4. **Depois de 1h05**, sem fechar o túnel, repita a pergunta. Responde sem pedir login? É a renovação.

**5. ChatGPT** (web, `https://chatgpt.com/plugins`; as fontes oficiais divergem sobre os planos:
Business, Enterprise e Edu com certeza, Plus e Pro talvez)

1. Botão **+** → **Add custom MCP server**. Nome "Bizu M0", endereço `https://…/api/mcp`,
   autenticação **OAuth** → **Create as a plugin**.
2. Conecte. A tela mostra "ChatGPT (chatgpt.com)"? **Autorizar**. Volta conectado, ou aparece
   erro? Copie o texto do erro.
3. Peça o contexto da conexão.
4. Teto de tokens (linha 16): no protótipo, Ctrl+C e rode de novo com `--sem-build --pesada` no fim
   do comando. No ChatGPT, abra o plugin e clique em **Refresh**. A "Ferramenta pesada" aparece, ou
   vem erro sobre 5.000 tokens? Copie o texto.

**6. Grok** (`https://grok.com/connectors`)

1. **New Connector** → **Custom**. Endereço `https://…/api/mcp`. Não preencha ID nem segredo.
2. Conclua a autorização. A tela mostra "registrado automaticamente" (DCR) ou um host (CIMD)?
3. Peça o contexto da conexão. Se falhar antes da tela, copie a mensagem: o registro de tráfego
   mostra até onde ele foi.

**7. Guardar e encerrar.** O registro já sai sem token, código, segredo e cookie:

```powershell
Copy-Item .data\trafego.ndjson "$HOME\Desktop\trafego-m0.ndjson"
```

Ctrl+C nas duas janelas; depois:

```powershell
docker stop bizu-proto-m0-pg
```

Apague o conector nos três aplicativos. Cole os resultados na tabela abaixo (ou mande a tabela e o
arquivo na sessão principal, que lê o tráfego e fecha as linhas).

| Linha | O que responder | O que procurar em `trafego.ndjson` | Resultado |
|---|---|---|---|
| 3 | Conectou? Respondeu? Respondeu depois de 1h05? | `passo: "token"` com `status: 200` e `grant_type` `authorization_code` e, depois, `refresh_token` | aguardando |
| 4 | Conectou? Texto do erro | `passo: "token"` com `client_id` do ChatGPT: `assercao` presente e 200, ou `error: "invalid_client"` | aguardando |
| 5 (P6) | O que a tela mostrou? | `passo: "register"` = DCR (`pedido.redirect_uris`, `token_endpoint_auth_method`); `authorize` com `client_id` em `https://` = CIMD; `code_challenge_method`; `rpc.protocolo` | aguardando |
| 16 | A ferramenta pesada apareceu? Texto do erro | `tools/list` 200 depois do **Refresh** | aguardando |

Se o ngrok atrapalhar (página de aviso no lugar da resposta), a alternativa é
`cloudflared tunnel --url http://localhost:6173`, que precisa ser instalado
(`winget install --id Cloudflare.cloudflared`). O túnel rápido dele não tem suporte oficial a SSE,
e o `initialize` responde em SSE: por isso é a segunda opção.

### Risco enquanto o teste não é feito

| Linha | Risco | Se falhar |
|---|---|---|
| 3 | Baixo: documento real, cliente oficial e fluxo inteiro passam | Não há plano B; trocar de versão e refazer |
| 4 | Médio: há relato de 2026-12-14 de que o painel de plugins da OpenAI troca o código só com PKCE, sem a asserção, e recebe "client registered for private_key_jwt cannot use none" | Não afrouxar a autenticação sozinho: volta ao proprietário (esperar a OpenAI, ou aceitar `none` com PKCE só para esse documento) |
| 5 | Alto: nada é documentado para o grok.com | DCR restrito por `MCP_DCR_ORIGINS`, já simulado; ou Grok fora do primeiro guia |
| 16 | Médio: só há relato de fórum | O guia manda ligar menos áreas no ChatGPT |

## Não conferido

- Nenhum aplicativo real conectou; nenhum túnel foi aberto.
- `npm run test:db` completo no protótipo: rodaram os 18 arquivos ligados a auth, não os demais.
- Fila de renovação com mais de um processo.
- O fechamento de `continue` e `consent` também no `hooks.before`, com a exceção do aceite em
  processo: o protótipo só os fecha na borda.
- A leitura da conexão com RLS ao montar o token: a tabela do protótipo não tem RLS. Na spec ela usa
  `withPlatformScope("mcp.claims", …)`.
- Tabelas do protótipo contra a saída de `npx auth generate`: a M1a gera e compara.
- `metadataStaleIfError` do `cimd()` (usar o documento guardado se o site do aplicativo cair)
  existe e parece útil; não foi exercitado. `originBoundFields` com `client_uri` é mais rígido que
  o rascunho do CIMD: os documentos atuais de Claude, Claude Code e ChatGPT passam.
- No teste pelo navegador, com o servidor de desenvolvimento, login e 2FA levaram 14 e 20 s uma
  vez cada. Não se repetiu fora dele (0,1 a 1,1 s, igual com e sem os plugins); a causa não foi achada.

## Textos para a sessão principal aplicar

**`CLAUDE.md`, "Fluxo de trabalho", no fim do passo 1** (texto aprovado em `spec.md`, "Paradigma MCP"):

> Toda SPEC de feature nova traz a seção "Impacto no MCP", inclusive quando a resposta é
> **nenhum**, com o motivo. É aviso e sugestão: criar a ferramenta é decisão e trabalho à parte.
> Ação de saída ou de compromisso (enviar WhatsApp ou e-mail, convidar, cobrar, exclusão da LGPD,
> personificar) nunca vira ferramenta sem spec própria; exclusão de registro é sempre um pedido
> que a pessoa aprova na tela; token OAuth nunca vale como sessão da API.

**`docs/context/INDEX.md`**, linha nova depois da do MCP (menos de 200 bytes):

```markdown
| MCP, fase M0: provas, versões, mudanças e roteiro com os aplicativos | `docs/specs/mcp/m0-inventario.md` |
```

**`docs/context/status.md`**, no fim do item do MCP:

> **Fase M0** (2026-12-24, `docs/specs/mcp/m0-inventario.md`): parte local concluída com
> `better-auth` 1.7.32, sem código de produto. As mudanças A1 a A8 foram aprovadas e estão na spec.
> Espera o proprietário o teste com Claude, ChatGPT e Grok reais (linhas 3, 4, 5 e 16; a 5 fecha a
> P6). O branch local `proto/m0` fica até esse teste.
