# SPEC: MCP (servidor para assistentes de IA)

- **Status:** aprovada em 2026-12-24 pelo proprietário, com as decisões P1 a P5 do PRD
  aplicadas. A P6 (registro automático do Grok) segue em aberto e fecha depois da fase M0. A
  aprovação vale para este desenho; o que a M0 mudar nele volta ao proprietário. O que depende de prova na
  versão instalada está marcado **(M0)** e listado em `spec-plano.md`
- **Alterada em 2026-12-24 pela M0** (`m0-inventario.md`): as mudanças A1 a A8, aprovadas pelo
  proprietário no mesmo dia, já estão no texto. Falta o teste com os aplicativos reais (linhas 3, 4,
  5 e 16)
- **Alterada em 2026-12-24 pela spec do assistente de chat** (`docs/specs/assistant-chat/spec.md`,
  "Impacto no MCP"): confirmação por clique e decisão de aprovação no núcleo de ferramentas,
  variáveis do núcleo com prefixo `TOOL_`, escopo `portal` no registro e as rotas do chat na lista
  negra. A revisão de segurança daquela spec acrescentou ao núcleo os registros com desfecho, a
  `budgetKey` do principal e a decisão amarrada à origem. O que o MCP expõe não mudou: 37
  ferramentas, sem portal
- **Alterada em 2026-12-24 pela spec dos agentes** (`docs/specs/agentes/spec.md`, "Impacto no
  MCP"): no núcleo de ferramentas, a origem `agent` na confirmação por clique, os campos
  `autonomous`, `only`, `audience`, `dryRun`, `unattended` e `run`, o conjunto `conhecimento` (duas
  ferramentas de consulta, que o MCP expõe só com o conjunto ligado) e as rotas dos agentes na
  lista negra; aqui, o item dos agentes em "Portas para as próximas specs", a origem `agent` na
  D22 e uma nota na D11. As demais decisões não mudaram
- **PRD:** `docs/specs/mcp/prd.md`
- **Contexto carregado:** `core.md`, `ai-engineering.md`, `status.md`, `tech/06-hono-api.md`,
  `tech/07-banco-drizzle.md`, `tech/08-auth.md`, `tech/21-tenant-rbac.md`, `tech/22-admin.md`,
  `tech/23-billing-planos.md`, `tech/26-seguranca.md`, `tech/27-lgpd-arquivos.md`, `lgpd.md`
- **Referências estudadas (somente leitura):** NexWei, spec `048` e notas (modelo principal: mesma
  base, MCP em produção com Claude e ChatGPT); ZAP CRM BR, specs `089`, `091`, `092` e `093`
  (apoio). Cada decisão reaproveitada cita a origem (`NexWei MC-Dn`, `ZAP 091 A-n`).

> Este arquivo é o índice. Abra só a parte da fase em que está trabalhando.

| Arquivo | Conteúdo | Fases |
|---|---|---|
| `spec.md` | Onde entra, arquitetura, módulo e pontos de contato, variáveis, decisões, paradigma, portas para as próximas specs, contexto | todas |
| `spec-autorizacao.md` | OAuth 2.1, aplicativos e como cada um se registra, conexão de organização e da plataforma, tabelas, rotas e telas, revogação | M0, M1, M7 |
| `spec-ferramentas.md` | Registro `defineTool`, execução, confirmação, exclusão com aprovação na tela, conjuntos, catálogo inicial, contrato portátil, peso | M2 a M8 |
| `spec-seguranca.md` | Ameaças, injeção de prompt, limites, auditoria, LGPD, CSP e CSRF, falha fechada | todas |
| `spec-plano.md` | Fases M0 a M8 com modelo recomendado, o que M0 precisa provar, testes, verificação com Inspector e com os três aplicativos, fontes | todas |
| `m0-inventario.md` | Respostas da M0 com evidência, versões exatas, mudanças A1 a A8 (aprovadas), roteiro do teste com os três aplicativos | M0, M1 |

## Onde entra

- [ ] Pública com SSR
- [x] API Hono: `POST /api/mcp`, os documentos `/.well-known/*`, o provedor OAuth em
      `/api/auth/oauth2/*` e a gestão em `/api/assistants/*`, `/api/me/assistants/*` e
      `/api/admin/assistants/*`
- [x] Auth standalone: `/autorizar-assistente` (consentimento), sem `loader` nem `action`
- [x] `/app`: `/app/configuracoes/assistentes` (conexões, organização, aprovações de exclusão)
- [x] `/admin`: `/admin/assistentes` (instalação, conexões por organização e a conexão da
      plataforma, só de leitura)
- [ ] `/portal`: fora (P1)

## Arquitetura

```text
Aplicativo (Claude, ChatGPT, Grok)
  |  HTTPS, Authorization: Bearer <JWT de 1 h, audiência = /api/mcp>
  v
POST /api/mcp ............ src/lib/mcp/server.ts   (sem estado: um servidor MCP por pedido)
  |  1. confere o token em processo   2. relê a conexão no banco   3. monta o principal
  v
registro de ferramentas .. src/lib/tools/          (núcleo: serve o MCP hoje; assistente e agentes depois)
  |  seleciona o que a conexão vê; orçamento; portão de confirmação; trilha
  v
despachante .............. src/lib/tools/dispatcher.ts
  |  api.fetch(pedido) em processo, com o principal em AsyncLocalStorage (nunca HTTP de rede)
  v
rota existente da API .... requireAuth -> requireTenant -> requirePermission -> zValidator -> serviço
  |                         (as mesmas guardas, limites, read_only, 2FA e auditoria da tela)
  v
withTenant(tenant da conexão) + RLS
```

Três ideias sustentam o desenho, todas vindas do NexWei e adaptadas:

1. **O MCP não tem regra de permissão própria.** A ferramenta chama a **rota** da API, em processo,
   em nome da pessoa da conexão (NexWei MC-D6). Tudo o que a tela respeita, o assistente respeita,
   sem segunda implementação. No Bizu isso inclui o que o NexWei não tem: `withTenant` e RLS,
   `TENANT_READ_ONLY`, `TENANT_2FA_REQUIRED`, o portão de telefone e as travas de limite do plano.
2. **O tenant nunca é argumento.** No Bizu as rotas nem têm o tenant no caminho: ele vem de
   `activeOrganizationId` no contexto, que para o assistente é o tenant **da conexão**, gravado no
   consentimento (NexWei MC-D5). A conexão da plataforma não tem tenant e só lê o `/admin` (D24).
3. **O que a conexão não pode, ela não vê.** Ferramenta fora do conjunto, da trava ou da permissão
   da pessoa não é registrada naquele pedido (NexWei MC-D10). Esconder não é a defesa (a rota
   decide de novo); é o que mantém a lista pequena e evita o modelo tentar o que não pode.

## Módulo e pontos de contato

Duas pastas, com papéis diferentes:

| Pasta | O que é | Sai? |
|---|---|---|
| `src/lib/tools/` | **Núcleo de ferramentas**: `defineTool`, invariantes, despachante, confirmação, desfecho, conjuntos e o catálogo (`catalog/<conjunto>.ts`). Não importa o SDK do MCP nem nada de `src/lib/mcp/` | Fica: o assistente e os agentes das próximas specs o usam. Só sai junto com o MCP, se o projeto não quiser IA nenhuma |
| `src/lib/mcp/` | **Módulo MCP**, opcional: servidor do protocolo, conferência do token, configuração dos plugins do Better Auth, lojas de `mcp_*`, rotas de gestão. Único lugar onde o SDK do MCP e os pacotes `@better-auth/{mcp,oauth-provider,cimd}` entram | Sai apagando a pasta e deixando `MCP_ENABLED` fora do ambiente |

Registro, como nos outros módulos (`src/lib/observability.ts`, `payments/registry.ts`): o núcleo
**descobre** `src/lib/mcp/index.ts` (`import.meta.glob`, com o desvio de `readdir` para o `tsx`) e só
o usa com `MCP_ENABLED=true`. O `index.ts` exporta `default: McpModule`:

```ts
export type McpModule = {
  /** Plugins do Better Auth (`jwt` + provedor OAuth). Vazio com o módulo desligado. */
  authPlugins(): BetterAuthPlugin[];
  /** Rotas montadas ANTES do `csrfGuard`: `/api/mcp`, `/.well-known/*`, `token` e `revoke`. */
  publicRoutes: Hono;
  /** Rotas de gestão, depois do `csrfGuard`: `/api/assistants/*`, `/api/me/assistants/*`, `/api/admin/assistants/*`. */
  appRoutes: Hono;
  /** Chamado por quem troca a senha, remove membro, anonimiza pessoa ou exclui organização. */
  revokeConnections(filter: { userId?: string; tenantId?: string }, reason: RevokeReason): Promise<void>;
};
```

**O que fica no núcleo, inerte sem o módulo** (a lista é fechada; o `check:module-removal -- mcp`
prova que lint, typecheck e testes passam sem a pasta):

| Ponto | Arquivo | O que muda |
|---|---|---|
| Principal | `src/lib/auth/principal.ts` (novo) | `AsyncLocalStorage<ToolPrincipal>`, `runAs(principal, fn)` e `currentPrincipal()`. Módulo folha, sem import do app |
| `requireAuth` | `src/api/auth.ts` | Antes de olhar o cookie: havendo principal, resolve a pessoa pelo banco (ver "O principal"). Principal de escopo `portal` é recusado aqui (401): ele só existe para o assistente de chat do portal e só passa em `requirePortalAuth` (`docs/specs/assistant-chat/spec-conversa.md`, "Portal") |
| `requirePlatform` | `src/api/auth.ts` | Com principal: passa **só** se a conexão é da plataforma, o método é `GET`, a pessoa é `platform_owner` e tem 2FA ligado (relido do banco a cada chamada). Qualquer outro caso, 403 `ASSISTANT_NOT_ALLOWED` |
| `requireTenant` | `src/api/permissions.ts` | Principal da plataforma: 403 `ASSISTANT_NOT_ALLOWED` (conexão da plataforma nunca entra em rota de organização) |
| `blockWhileImpersonating` | `src/api/impersonation.ts` | Com principal, 403 `ASSISTANT_NOT_ALLOWED`: toda mutação sensível já marcada fica fechada ao assistente sem lista nova |
| Chave do rate limit | `src/api/rate-limit.ts` (`clientKey`) | Com principal, a chave é a `budgetKey` dele (a conexão; no assistente de chat, a pessoa mais a organização), não o IP (o pedido interno não tem socket) |
| Auditoria | `src/lib/audit.ts` (`toRow`), `src/db/schema/audit.ts` | Colunas `via` e `via_id`, preenchidas pelo principal sem tocar nas chamadas existentes |
| Feature de plano | `src/lib/billing/features.ts` (novo) | `hasFeature(tenantId, feature)`: a primeira checagem de feature no servidor |
| Limite de plano | `src/lib/billing/limits.ts` | Métrica `mcp_connections` |
| Descoberta | `src/lib/auth/server.ts`, `src/api/app.ts` | `...mcp.authPlugins()` e as duas montagens |
| Schema | `src/db/schema/{tools,mcp,oauth}.ts` | Tabelas (existem sempre: migration é histórico) |
| Ambiente | `src/lib/env.ts`, `.env.example` | Variáveis `MCP_*` |
| Permissões | `src/lib/auth/permissions.ts` | Recurso `assistant` |
| Telas | `src/routes/`, `src/components/assistants/` | Somem do menu quando `/api/me` não traz o módulo |
| Ganchos | `src/lib/tenant/team.ts`, troca e redefinição de senha, `src/lib/admin/people.ts` (banir), `src/lib/lgpd/` | Chamam `revokeConnections` pelo módulo descoberto; sem ele, nada a fazer |
| Script de desenvolvimento | `scripts/mcp-dev-token.mjs` (`npm run mcp:dev-token`) | Token para o Inspector; recusa rodar em produção; sai junto com a pasta do módulo |

Adaptação ao Bizu: o NexWei não é template e espalhou o MCP por `auth.server.ts`, `app.ts`,
`principal.ts` e a auditoria sem a exigência de remover. Aqui os pontos acima são o contrato.

### O principal

`requireAuth` hoje é `createRequireAuth(resolveSession, …)`. A mudança é um ramo no início:

```ts
const principal = currentPrincipal();           // só existe dentro de runAs(), chamado pelo despachante
const resolved = principal
  ? await resolvePrincipal(principal)           // lê `user` no banco: banido, e-mail verificado, 2FA
  : cookieSession(headers);                     // caminho de hoje, intocado
```

- `resolvePrincipal` devolve `{ user, session: { id: "<via>:<viaId>", expiresAt }, activeOrganizationId: principal.tenantId }`
  (`null` na conexão da plataforma). Usuário banido ou inexistente: 401. O resto da função (e-mail,
  portão de telefone) roda igual.
- **Nada na requisição cria um principal**: nenhum cabeçalho, cookie ou parâmetro. Ele nasce só em
  `runAs`, cujo único chamador é o despachante (teste de arquitetura, como no NexWei).
- `requireTenant` não muda: relê `member` e o catálogo de papéis a cada chamada, então papel
  trocado ou pessoa removida vale na chamada seguinte, mesmo com o token ainda válido.
- `getDb()` e `getAuth()` são criados na primeira chamada. O que nasce dentro de `runAs` herda o
  contexto: o módulo aquece os dois **antes** do primeiro pedido (NexWei, `aquecimento.ts`).
- O despachante nunca segura transação aberta enquanto chama a rota (pool de 10, `tech/23`).

## Variáveis de ambiente

Todas em `src/lib/env.ts` e `.env.example`, nenhuma é segredo, nenhuma é obrigatória.

| Variável | Padrão | Significado |
|---|---|---|
| `MCP_ENABLED` | `false` | Só o texto `true` liga. Desligado: os plugins não carregam e todo endereço do módulo responde 404 |
| `MCP_ALLOWED_CLIENTS` | vazio | Origens `https://` dos aplicativos aceitos, separadas por vírgula (ex.: `https://claude.ai,https://chatgpt.com`). Vazio: ninguém conecta. Os valores por aplicativo saem da fase M0 |
| `MCP_DCR_ORIGINS` | vazio | Só existe se M0 provar que o Grok exige registro dinâmico (P6): origens `https://` aceitas como retorno de um cliente registrado sozinho. Vazio: registro dinâmico desligado |
| `MCP_RATE_PER_MIN` | `120` | Chamadas de ferramenta por conexão |
| `MCP_RATE_WRITE_PER_MIN` | `20` | Escritas por conexão (um resumo de confirmação conta) |

Do **núcleo de ferramentas**, com prefixo `TOOL_` porque governam as tabelas `tool_*`, que existem
e são usadas pelo assistente de chat mesmo sem o módulo MCP (eram `MCP_CONFIRMATION_TTL_MIN`,
`MCP_APPROVAL_TTL_MIN` e `MCP_CALL_RETENTION_DAYS` até a spec do assistente de chat):

| Variável | Padrão | Significado |
|---|---|---|
| `TOOL_CONFIRMATION_TTL_MIN` | `5` | Validade da confirmação, por código (MCP) ou por clique (assistente de chat) (1 a 60) |
| `TOOL_APPROVAL_TTL_MIN` | `15` | Validade do pedido de aprovação de exclusão (5 a 120) |
| `TOOL_CALL_RETENTION_DAYS` | `90` | Vida de `tool_call`, podada no `maintenance.prune` |

Valor inválido derruba a subida, como as demais (`env.ts`). Com `MCP_ENABLED=true`, `APP_URL`
precisa ser `https://` fora de `localhost` (o recurso do token é `${APP_URL}/api/mcp`). Trocar
`APP_URL` ou `BETTER_AUTH_SECRET` invalida tokens e chaves: vai para `tech/14-deploy.md`.

Não entram aqui chave de provedor de LLM, camada de provedor nem tabela de modelos: são da spec do
assistente de chat (`docs/specs/assistant-chat/spec-modelo.md`, variáveis `AI_*`).

## Decisões

| # | Decisão | Motivo | Alternativa descartada | Origem |
|---|---|---|---|---|
| D1 | Servidor remoto, Streamable HTTP, **sem estado**, em `/api/mcp`, no processo do Hono, atendendo no mesmo endereço a revisão `2026-07-28` e o `initialize` das revisões de 2025 | É o que Claude, ChatGPT e Grok conectam; sem estado funciona com várias réplicas; parte das conexões do Claude ainda abre com `initialize` | stdio, pacote npm, serviço à parte; servidor só `2026-07-28` (`legacy: "reject"`) | NexWei MC-D1; o ZAP ficou em stdio e adiou o remoto (090 M-16) |
| D2 | Credencial da pessoa por OAuth 2.1; sem chave de API | Permissão e auditoria por pessoa; nenhum segredo copiado | Chave por organização (ZAP) | NexWei MC-D2 |
| D3 | Servidor de autorização = plugins do Better Auth na instância `auth`; nenhum OAuth escrito à mão | Fluxo, PKCE, rotação e metadados já prontos e testados | Implementação própria; serviço externo | NexWei MC-D3 |
| D4 | O token tem a audiência do MCP; a API não o aceita e o MCP não o repassa. O plugin `bearer` nunca é ligado | Token de assistente não pode virar sessão | Aceitar `Bearer` em `requireAuth` | NexWei MC-D4 |
| D5 | Conexão = pessoa + **um** tenant + aplicativo, escolhida no consentimento. A conexão da plataforma (D24) é outra conexão, sem tenant; nenhuma conexão é das duas coisas | Isolamento estrutural; o modelo não escolhe tenant | Tenant como argumento da ferramenta | NexWei MC-D5 |
| D6 | A ferramenta chama a rota em processo, com o principal em `AsyncLocalStorage` | Uma só implementação de guardas, limites e auditoria | Ferramenta chamando o serviço direto (duplica `requirePermission`, `read_only`, 2FA, telefone); HTTP de volta | NexWei MC-D6; ZAP "não fazer": agente chamar o próprio sistema por HTTP |
| D7 | Lista positiva de rotas por ferramenta, mais lista negra por padrão de caminho; sem ferramenta genérica de HTTP | O alcance é o catálogo revisado | `chamar_api` | NexWei MC-D7 |
| D8 | Desligado por padrão em três níveis: instalação, organização, conexão | Publicar não liga nada | Ligado por padrão | NexWei MC-D8 |
| D9 | Categorias `read`, `write`, `configure`, `delete`, cada uma com trava e escopo; a primeira versão publica `read`, `write` e `delete`; `configure` fica para a fase M8 | O tipo já nasce completo: a fase seguinte não migra | Só leitura e escrita no tipo | NexWei MC-D9; P3 (decisão de 2026-12-24) |
| D10 | Conjuntos; `basico` sempre; o que não está ligado não é registrado | Lista pequena, escolha melhor do modelo | Catálogo inteiro em toda conexão | NexWei MC-D10 |
| D11 | Ação de saída ou de compromisso nunca é ferramenta sem spec própria. **(agentes)** A resposta automática no WhatsApp da spec dos agentes não muda esta decisão: o texto sai pelo executor, não por ferramenta (A18 de lá) | Único portão que resiste a injeção de prompt | Confiar em confirmação | NexWei MC-D11; ZAP 091 A-19 |
| D12 | Confirmação por código de uso único gravado no banco, preso à ferramenta, aos argumentos e ao estado lido | `confirm: true` é preenchido pelo modelo | Booleano de confirmação | NexWei MC-D12; ZAP 091 F4B-2 (problema aberto lá) |
| D13 | Segredos nunca, nem para leitura; alterar equipe, papéis, cobrança, sessões e a configuração do próprio MCP fica fora (a equipe só é consultada, por nome e papel) | Escalada de privilégio e vazamento | Leitura mascarada | NexWei MC-D15, MC-D16 |
| D14 | Dado pessoal de terceiros só em conjunto com interruptor próprio do owner; resposta mínima por lista branca de campos | LGPD: o que sai vai ao fornecedor do assistente | Devolver o JSON da rota | NexWei MC-D18 |
| D15 | Conteúdo do produto é dado: `quoted()` nos resumos e `third_party_content` nas leituras | Injeção por mensagem de WhatsApp e por cadastro | Texto solto | NexWei MC-D19; ZAP 092 D-1 |
| D16 | Auditoria: a pessoa é o ator; `audit_log.via` e `via_id` dizem por onde; `tool_call` sem argumentos nem resultado | Rastro sem guardar conteúdo | Ator "assistente"; gravar argumentos | NexWei MC-D21, adaptado (coluna em vez de `actor_type` novo) |
| D17 | Limite de chamadas por conexão, no store do `rateLimit` (Postgres em produção) | Os aplicativos chegam todos do IP do fornecedor; o store do Bizu já é compartilhado entre réplicas | Limite por IP; contador em memória (resto aceito no NexWei) | NexWei MC-D22, melhorado |
| D18 | Nomes de ferramenta em português, `verbo_recurso`, minúsculas sem acento; títulos e descrições em PT-BR. Código (tipos, funções, tabelas) em inglês, como o resto do Bizu | O modelo escolhe pelo vocabulário que a pessoa usa na tela | Nomes em inglês | NexWei MC-D23 |
| D19 | Plano: feature `mcp` e limite `mcp_connections` | Recurso que custa e que o projeto derivado pode cobrar | Sem gate (NexWei MC-D25) | P4 |
| D20 | Termo versionado, aceito pelo owner e por quem conecta | Registro do consentimento; não substitui parecer jurídico | Aceite implícito | NexWei MC-D26 |
| D21 | **Registro de ferramentas fora do módulo MCP**, com a origem (`mcp`, `assistant`, `agent`) no contexto de execução | A mesma ferramenta serve as próximas specs; o ZAP ficou com quatro registros e regras duplicadas | Registro dentro de `src/lib/mcp/` | ZAP 089/091 (lição) |
| D22 | `tool_confirmation`, `tool_approval` e `tool_call` são do núcleo de ferramentas, com `via` e `via_id`. As duas decisões humanas também são funções do núcleo: `confirmByClick` (só a origem `assistant`; **(agentes)** e a origem `agent`) e `decideApproval` (toda origem) | No assistente nativo o registro é consumido por um clique humano na tela, que é a garantia que o MCP não dá; e a aprovação de exclusão precisa funcionar sem o módulo MCP | Tabelas `mcp_*`; rota de aprovar só dentro do módulo MCP | ZAP 091 F4B-2, 093 E-13; assistente de chat C14 e C15 |
| D23 | Portal fora **do MCP**. O registro de ferramentas tem o escopo `portal` (só leitura, lista nominal de rotas), usado só pelo assistente de chat do portal; nenhuma conexão MCP é de portal | Outra instância de autenticação, pouco a consultar | Segundo servidor de autorização em `portalAuth` | P1; assistente de chat C23 |
| D24 | **MCP da plataforma na primeira versão, só de leitura:** conexão própria, sem tenant, para `platform_owner` com 2FA ligado; conjunto `plataforma` (resumo, organizações, planos, usuários); nenhuma rota que leia clientes dos owners; interruptor próprio, desligado por padrão | Decisão do proprietário. O `/admin` atravessa todos os tenants: por isso é leitura por lista nominal de rotas, e `requirePlatform` nega todo o resto ao principal | Escrita no `/admin`; `platform_support` conectando; misturar ferramentas de organização e de plataforma na mesma conexão | P2 (decisão de 2026-12-24); travas do ZAP 091 (A-14, A-16, A-19) |
| D25 | Aplicativo identificado pelo documento de metadados (CIMD), de origem na lista `MCP_ALLOWED_CLIENTS`. Registro dinâmico (DCR) desligado; só entra, restrito por origem de retorno (`MCP_DCR_ORIGINS`), se M0 provar que o Grok não conecta de outro jeito | Só conecta aplicativo que o proprietário da plataforma escolheu; o padrão MCP depreciou o DCR em `2026-07-28` | DCR aberto; lista fixa de retornos no código | NexWei AJ-7; P6 |
| D26 | `token` e `revoke` do provedor montados antes do `csrfGuard` | O `csrfGuard` do Bizu recusa formulário sem `Origin`, e é assim que os aplicativos trocam o código; essas rotas não usam cookie | Afrouxar o `csrfGuard` | Adaptação ao Bizu |
| D27 | Só ferramentas e `instructions` na primeira versão: sem `resources`, `prompts`, elicitação, `outputSchema` nem interface embutida | Sem estado; nem todo aplicativo implementa; `outputSchema` pesa na lista | Elicitação para confirmar (NexWei propôs e não fez) | NexWei 14.4 |
| D28 | Contrato de entrada no subconjunto portátil de JSON Schema (`spec-ferramentas.md`) | Os cinco provedores de LLM das próximas specs já estão decididos | Zod livre, convertido como der | Decisão do proprietário de 2026-12-24 |
| D29 | `better-auth`, `@better-auth/mcp` e `@better-auth/cimd` na mesma versão exata (`1.7.32`, provada na M0; no mínimo `1.7.27`); protocolo por `@modelcontextprotocol/server` 2.x; sem `@hono/mcp` | Os plugins mudam a cada versão menor e exigem versões casadas; o `@hono/mcp` está preso ao SDK 1.x, que para em `2025-11-25` | Intervalo `^`; `oidcProvider` e o plugin `mcp` do core (removidos na 1.7) | NexWei (armadilha do `ERESOLVE`); documentação de 2026-12-24 |
| D30 | Toda autorização passa pela tela de consentimento, e um só `POST` concede (A1); consentimento guardado não aprova pedido novo | Mantém a regra "nada é concedido em GET" e mostra à pessoa o que mudou | Aprovação silenciosa na renovação | NexWei (`postLogin.shouldRedirect`) |
| D31 | **Exclusão só por aprovação da pessoa na tela do Bizu.** A ferramenta `delete` abre um pedido (`tool_approval`) e não alcança a rota de exclusão; quem executa é o clique da pessoa, com a sessão dela, pela mesma rota da tela. Registros: cliente, etiqueta e campo adicional | Decisão do proprietário: excluir na primeira versão, com confirmação fora do alcance do modelo. Código e nome digitado são campos que o modelo preenche | Código + nome esperado (o desenho anterior desta spec); elicitação pelo aplicativo (nem todos têm, e só existe em `2026-07-28`) | P3 (decisão de 2026-12-24, e o desenho da aprovação na tela confirmado pelo proprietário no mesmo dia); ZAP 091 F4B-2 |

## Paradigma MCP: como toda feature futura declara o impacto

Regra para o `CLAUDE.md` (seção "Fluxo de trabalho", passo 1), aplicada na fase M0:

> **Feature nova:** a SPEC traz a seção "Impacto no MCP", inclusive quando a resposta é
> **nenhum**, com o motivo. É aviso e sugestão: criar a ferramenta é decisão e trabalho à parte.
> Ação de saída ou de compromisso (enviar WhatsApp ou e-mail, convidar, cobrar, exclusão da LGPD,
> personificar) nunca vira ferramenta sem spec própria; exclusão de registro é sempre um pedido
> que a pessoa aprova na tela; token OAuth nunca vale como sessão da API.

Seção nova em `docs/specs/_templates/spec.md`:

```markdown
## Impacto no MCP

<"Nenhum", com o motivo (só tela pública, ação de saída, o proprietário deixou para depois), ou a
tabela abaixo, uma linha por ferramenta.>

| Ferramenta | Faz | Rota | Conjunto | Categoria | Permissão | Confirmação | Dado pessoal |
|---|---|---|---|---|---|---|---|
| `verbo_recurso` | <uma frase> | `GET /api/<recurso>` | <um de `sets.ts`> | read / write / configure / delete | `recurso:ação` | nenhuma / código / aprovação na tela (só `delete`) | não / sim (qual conjunto com interruptor) |

- **Peso:** <KB estimados> contra a folga medida por `registry.test.ts`.
- **Vai junto:** nome escrito à mão no teste de registro, snapshot, `tech/31-mcp.md`.
```

O como fazer (uma ferramenta nova em poucas linhas) entra em `docs/context/receitas.md`.
Origem: NexWei, `CLAUDE.md` e `docs/context/prd-spec.md` (texto adaptado: aqui a rota não tem o
tenant no caminho e existe a coluna "Permissão").

## Portas para as próximas specs

Decidido aqui para não ser reaberto; **nada disto é implementado nesta spec**.

- **Provedores de LLM (decisão do proprietário, 2026-12-24):** o assistente de chat e os agentes
  integram Anthropic, OpenAI, xAI (Grok), Gemini e OpenRouter, com o OpenRouter como padrão e os
  outros quatro em conjunto com ele. Consequência aqui: o contrato portátil (D28).
- **Assistente de chat nativo (spec 2, escrita em `docs/specs/assistant-chat/`):** vira mais uma
  origem (`via: "assistant"`) do mesmo `runTool`. Não passa pelo OAuth nem pelo `/api/mcp`: a
  sessão da tela já identifica a pessoa, e o adaptador monta o principal direto. A confirmação usa
  o mesmo `tool_confirmation`, consumido por um botão na conversa (`confirmByClick`, sem código
  devolvido ao modelo: D22), e a exclusão usa o mesmo `tool_approval` (D31), com o botão dentro
  da conversa (`decideApproval`). Aquela spec acrescentou ao núcleo o escopo `portal` e duas
  ferramentas de leitura do portal, que o MCP não expõe.
- **Agentes e sub-agentes (spec 3):** `via: "agent"`, com `viaId` da execução. O que precisam e já
  está previsto no contexto de execução: origem, orçamento por origem, `hourlyLimit` por
  ferramenta, seleção por conjunto, e resultado truncado e marcado como dado. **(agentes)** A
  spec 3 foi escrita em `docs/specs/agentes/` e decidiu o contrário do que este item previa: o
  agente que roda sem pessoa (por evento ou agenda) **não** ganha identidade nem permissões
  próprias; age com o principal de um **responsável nomeado**, e para sem ele (PA4 de lá). O
  principal continua sempre uma pessoa. O que aquela spec acrescentou ao núcleo está em
  `spec-ferramentas.md`, marcado "(agentes)": confirmação por clique na origem `agent`,
  `autonomous`, `only`, `audience` e `external`, `dryRun`, `unattended`, o campo `run`, o conjunto
  `conhecimento` e as rotas novas na lista negra.
- **RAG (spec 3):** entra como ferramenta de leitura do catálogo, com falha de busca distinta de
  resultado vazio (ZAP 092 D-11). **(agentes)** É o conjunto `conhecimento`, com duas ferramentas.
- **Otimização de contexto (spec 4):** rule `mcp.md` com `paths:` e skill `ctx-mcp` já seguem o
  orçamento de contexto de `ai-engineering.md`. **(contexto)** A spec 4 foi escrita em
  `docs/specs/otimizacao-contexto/` e aprovada em 2026-12-24. Valem o formato e os tetos de
  lá (`spec-formatos.md`, "O que muda nas specs dos itens 1 a 3"): rule só em `.claude/rules/`,
  com `description:` e o `.mdc` gerado; `src/lib/tools/**` em rule própria (`ferramentas`), porque
  o núcleo é usado pelos três itens; skill só com o roteiro de leitura; e
  `npm run context:check` ao fim de cada fase.
- **O que este desenho proíbe às próximas specs:** agente chamar o `/api/mcp` do próprio sistema;
  segundo registro de ferramentas; ferramenta que recebe tenant como argumento.

## Atualização de contexto

- [ ] `docs/context/tech/31-mcp.md` (novo): estado, arquivos, pegadinhas. Se passar de ~300
      linhas, dividir em `31-mcp.md` (servidor e autorização) e `32-ferramentas.md`.
      **(contexto)** Pela spec 4 o corte é em bytes: "Mapa do arquivo" acima de 30.000, dividir
      acima de 60.000
- [ ] `docs/context/INDEX.md`: linha "MCP, ferramentas de IA, conexões de assistentes"
- [ ] `docs/context/core.md`: arquitetura (o `/api/mcp`) e a regra de decisão do principal
- [ ] `docs/context/receitas.md`: "ferramenta nova" e "conjunto novo"
- [ ] `docs/context/status.md`: fases M0 a M8
- [ ] `tech/06-hono-api.md`, `08-auth.md`, `21-tenant-rbac.md`, `22-admin.md`,
      `23-billing-planos.md`, `26-seguranca.md`, `27-lgpd-arquivos.md`, `lgpd.md`, `14-deploy.md`,
      `16-bugs-riscos.md`: o trecho de cada um
- [ ] `CLAUDE.md`: regra do paradigma e as duas inegociáveis (token e ação de saída)
- [ ] `docs/specs/_templates/spec.md`: seção "Impacto no MCP"
- [ ] Rules `.claude/rules/mcp.md` e `.cursor/rules/mcp.mdc` (em par), com `paths:`
      `src/lib/mcp/**`, `src/lib/tools/**`, `src/components/assistants/**`; ajuste em `api-hono` e
      `auth` (o principal). **(contexto)** Pela spec 4: só o `.md` é escrito, o `.mdc` vem de
      `npm run rules:sync`, e `src/lib/tools/**` fica na rule `ferramentas`
- [ ] Skill `ctx-mcp`
- [ ] `README.md`: o recurso, a variável e o link do guia; `docs/guides/mcp-conexao.md` (novo)
- [ ] `CHANGELOG.md` e `atualizar-template.md`: migrations e variáveis novas
