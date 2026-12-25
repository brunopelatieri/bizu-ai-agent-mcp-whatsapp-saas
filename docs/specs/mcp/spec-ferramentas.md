# SPEC: registro de ferramentas, catálogo inicial e contrato portátil

- **Parte de:** `docs/specs/mcp/spec.md`
- **Origem do desenho:** `definirFerramenta` do NexWei (`src/mcp/definir-ferramenta.ts`, `registro.ts`,
  `despachante.ts`, `confirmacao.ts`, `desfecho.ts`), movido para fora do módulo MCP e com a
  origem da chamada no contexto, para servir também o assistente e os agentes (D21).
- **Alterada em 2026-12-24 pela spec do assistente de chat** (`docs/specs/assistant-chat/spec.md`,
  "Impacto no MCP"). Os trechos novos estão marcados com **(assistente de chat)**. A revisão de
  segurança daquela spec acrescentou os registros com desfecho, a `budgetKey` e a decisão amarrada
  à origem (itens 6 a 8 de lá).
- **Alterada em 2026-12-24 pela spec dos agentes** (`docs/specs/agentes/spec.md`, "Impacto no
  MCP"). Os trechos novos estão marcados com **(agentes)**.

## Arquivos de `src/lib/tools/`

| Arquivo | Faz |
|---|---|
| `define-tool.ts` | `defineTool` e as invariantes que falham **ao carregar** |
| `types.ts` | `ToolSpec`, `ToolContext`, `ToolPrincipal`, `Outcome`, `DeclaredRoute` |
| `sets.ts` | Listas fechadas: conjuntos, categorias, travas, escopos (a mesma lista dos `CHECK` do SQL) |
| `fields.ts` | Campos prontos: `idField`, `freeText`, `pageField`, `limitField`, `dateField`, `confirmationField` |
| `portable-schema.ts` | Conversão Zod → JSON Schema, `assertPortable` e `toStrictJsonSchema` |
| `registry.ts` | `selectTools(catalog, access)` e `runTool(tool, args, env)`: o ponto único de execução |
| `dispatcher.ts` | Monta o caminho, valida os segmentos e chama `api.fetch` dentro de `runAs` |
| `confirmation.ts`, `confirmation-store.ts` | Portões, `confirmByClick` (origens `assistant` e, **(agentes)**, `agent`) e o único escritor de `tool_confirmation` |
| `approval.ts`, `approval-store.ts` | Pedido de aprovação humana, `decideApproval` (o clique, para toda origem) e o único escritor de `tool_approval` |
| `call-store.ts` | Único escritor de `tool_call` |
| `outcome.ts` | `ok`, `fail`, `quoted()`, `thirdParty()`, `textForModel()` |
| `errors.ts` | Tabela única que traduz o erro da API para o modelo |
| `catalog/<conjunto>.ts`, `catalog/index.ts` | As ferramentas; `TOOLS` é a concatenação, na ordem da lista |
| `testing.ts` | API de mentira para o teste por ferramenta |

Regras de import, provadas por teste de arquitetura: `catalog/*` não importa `@/db`, `node:*`,
`getEnv`, sessão nem rede (a ferramenta só fala pelo `ctx`); `src/lib/tools/` não importa
`src/lib/mcp/` nem o SDK do MCP; `runAs` tem um único chamador (`dispatcher.ts`).

## `defineTool`

```ts
export type ToolCategory = "read" | "write" | "configure" | "delete";
export type ToolScope = "tenant" | "platform" | "portal"; // "platform" e "portal" só existem em `read` (D24, D23)
export type ToolOrigin = "mcp" | "assistant" | "agent";   // "mcp" nesta spec; "assistant" na spec do assistente de chat; "agent" na spec dos agentes
export type Confirmation = "none" | "token" | "human";    // "human": aprovação na tela, só em `delete` (D31)

export type DeclaredRoute = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Caminho de uma rota de tenant (em `scope: "platform"`, um `GET` de `PLATFORM_READABLE`).
   *  Não existe segmento de organização: o tenant é o da conexão. */
  path: `/api/${string}`;
  params?: Record<string, "uuid" | "int">;
};

/** Quem a ferramenta representa. Montado pelo adaptador (o servidor MCP, o chat), nunca pela ferramenta. */
export type ToolPrincipal = {
  via: ToolOrigin;
  viaId: string;              // conexão MCP; conversa do assistente; execução do agente
  /** Chave dos limites do núcleo e do `clientKey`. No MCP é a conexão; no assistente de chat, a pessoa mais a organização. */
  budgetKey: string;
  userId: string | null;      // `null` só com `scope: "portal"`
  /** Só com `scope: "portal"` (assistente de chat): a pessoa do portal e a ficha dela no tenant. */
  portal?: { portalUserId: string; customerId: string };
  scope: ToolScope;           // uma conexão é de UMA organização ou da plataforma, nunca das duas
  tenantId: string | null;    // `null` só com `scope: "platform"`
  app?: string;               // nome do aplicativo, para a auditoria e para `contexto_da_conexao`
  /** (agentes) Simulação: ferramenta que não é `read` valida, não chama a rota e devolve `simulado`. */
  dryRun?: true;
  /** (agentes) Execução sem pessoa na tela: a pendência que ela abre usa o prazo da fila de decisões. Só restringe. */
  unattended?: true;
  /** (agentes) Contexto da execução, só leitura. Não autentica nem autoriza nada: `knowledgeBaseIds` e `audience` só estreitam a busca. */
  run?: {
    runId: string; rootRunId: string;
    knowledgeBaseIds: readonly string[];
    audience: "internal" | "external";
    subject?: { type: string; id: string };
  };
};

export type ToolAccess = {
  role: string;                         // papel no tenant; `platform_owner` na conexão da plataforma
  tenantName: string | null;            // `null` na conexão da plataforma
  permissions: readonly Permission[];   // as da pessoa AGORA, de `permissionsOf` (`requireTenant`)
  locks: { write: boolean; configure: boolean; delete: boolean };
  sets: readonly ToolSet[];
  /** (agentes) Se presente, só passa a ferramenta cujo nome está na lista. Só restringe. */
  only?: readonly string[];
  /** (agentes) Padrão "internal". Com "external", só passa ferramenta `external`. Só restringe. */
  audience?: "internal" | "external";
  /** (agentes) Só com `via: "agent"`: nomes de ferramentas `write` que rodam sem clique. Vazio fora de execução sem pessoa. */
  autonomous?: readonly string[];
};

export type ToolContext<Route extends string = string> = {
  principal: ToolPrincipal;
  access: ToolAccess;
  call(route: Route, request?: { params?: Record<string, string | number>;
    query?: Record<string, string | number | boolean | undefined>; body?: unknown }): Promise<ApiResult>;
  requireConfirmation(args: Record<string, unknown>, summary: Summary, options?: { state?: unknown }): Promise<Outcome | null>;
  /** Abre (ou reencontra) o pedido de aprovação e devolve `aprovacao_pendente`. Nunca executa. */
  requestApproval(target: { type: string; id: string }, summary: Summary, options?: { state?: unknown }): Promise<Outcome>;
  skipConfirmation(): void;
};

export type ToolSpec<F extends Record<string, z.ZodType>, R extends Record<string, DeclaredRoute>> = {
  name: string;                 // verbo_recurso, pt-BR sem acento, `^[a-z][a-z0-9_]{2,63}$`
  set: ToolSet;
  category: ToolCategory;
  scope?: ToolScope;            // padrão "tenant"
  /** O que a pessoa precisa ter para a ferramenta APARECER. Quem autoriza é a rota. `null`: só ser membro. */
  permission: Permission | readonly Permission[] | null;
  confirmation?: Confirmation;  // padrão: "human" em delete, "none" no resto
  /** Só em `delete`: a rota que o clique da PESSOA executa. A ferramenta não a alcança por `ctx.call`. */
  approval?: { route: DeclaredRoute; body?: (target: { id: string; label: string }) => unknown };
  conditionalConfirmation?: true;
  /** (agentes) Pode ser usada quando quem conversa é um terceiro (`access.audience = "external"`). Só em `read`. */
  external?: true;
  additive?: true;              // escrita que só acrescenta: `destructiveHint: false`
  hourlyLimit?: number;         // teto próprio por origem (1 a 1000), nunca em `read`
  title: string;
  description: string;          // 20 a 350 caracteres
  input: F;                     // todo campo com `.describe()`; vira `z.strictObject`
  routes: R;                    // lista positiva do que o MODELO alcança
  execute(ctx: ToolContext<keyof R & string>, args: z.infer<z.ZodObject<F>>): Promise<Outcome>;
};

export function defineTool<F, R>(spec: ToolSpec<F, R>): DefinedTool;

export type Outcome =
  | { kind: "ok"; data: unknown }
  | { kind: "refused"; code: string; content: Record<string, unknown> }
  | { kind: "error"; code: string; content: Record<string, unknown> };
```

`DefinedTool` guarda o que os adaptadores leem: `name`, `title`, `description`, `inputSchema`
(Zod), `jsonSchema` (portátil, calculado uma vez), `annotations`, `set`, `category`, `scope`,
`permission`, `confirmation` e `execute`. As anotações são derivadas, nunca escritas à mão:
`readOnlyHint = category === "read"`; `destructiveHint` explícito em toda escrita (`!additive`);
`idempotentHint` só onde a rota é idempotente por contrato; `openWorldHint: false` sempre (o
servidor não fala com o mundo: D11).

### Invariantes que falham ao carregar

Cada uma é um `throw new Error("Ferramenta <nome>: …")` no import, antes de o servidor subir.

- Nome no padrão; conjunto, categoria e escopo conhecidos; título; descrição de 20 a 350 caracteres.
- `read`: só rotas `GET` e sem confirmação. Categoria de escrita sem rota de escrita não carrega
  (é `read`).
- **`delete`:** exige `confirmation: "human"` e `approval`; em `routes` só entra `GET` (ler o
  alvo); a rota de `approval` é `DELETE` e está na lista nominal `APPROVABLE_ROUTES`. `"human"` e
  `approval` só existem em `delete`. Nenhuma ferramenta alcança um `DELETE` de registro por
  `ctx.call`: `DELETE` em `routes` só na lista nominal `DELETE_OUTSIDE_DELETE` (desfazer um
  vínculo), com o motivo.
- `conditionalConfirmation` só com `token`; `additive` só em `write` e `configure` sem
  confirmação.
- Toda rota começa por `/api/`, tem tipo declarado para cada `:param` e não bate na lista negra
  (abaixo).
- **`scope: "platform"`:** só `category: "read"`, só `GET`, só o conjunto `plataforma`, e toda rota
  está na lista nominal `PLATFORM_READABLE`. `scope: "tenant"` nunca declara rota `/api/admin/*`.
- **`scope: "portal"` (assistente de chat):** só `category: "read"`, só `GET`, só o conjunto
  `portal`, e toda rota está na lista nominal `PORTAL_READABLE` (hoje só
  `/api/portal/customer`). Regra da lista: a rota passa por `requirePortalTenant`, não escreve e
  não recebe id; a ficha sai sempre da sessão. `/api/portal/me` fica fora: devolve todas as
  organizações da pessoa e escreve em um `GET`. Só o adaptador do
  assistente monta principal de portal; o servidor MCP nunca (D23).
- `permission` existe no catálogo `statements` (`src/lib/auth/permissions.ts`); em
  `scope: "platform"` e em `scope: "portal"` é sempre `null` (quem decide é `requirePlatform` ou
  `requirePortalAuth` com `requirePortalTenant`).
- Todo campo de `input` tem `.describe()`. `confirmacao` existe, e é opcional, quando a
  confirmação é `token`, e não existe nos outros casos. Ferramenta `delete` não tem campo de
  confirmação nenhum: não há o que o modelo preencher.
- Nenhum campo chamado `tenant_id`, `organization_id`, `organizacao_id`, `org` ou `user_id` da
  própria pessoa (D5; ZAP 089 D-16).
- `jsonSchema` passa em `assertPortable` ("Contrato portátil").
- `catalog/index.ts`: nome repetido não carrega.

O teste `tests/db/rbac-tools.test.ts` fecha o que a invariante não alcança: para cada ferramenta e
cada papel estático, **a ferramenta aparece se e só se as rotas declaradas respondem** (a permissão
declarada não pode divergir da rota).

## Execução: `runTool`

Ponto único, usado por todo adaptador. Nunca lança.

1. **Entrada:** `null` vira ausente; `z.strictObject(input).safeParse`. Recusada pelo contrato:
   `entrada_invalida`, sem contar no orçamento nem em `tool_call`.
2. **Orçamento** da origem (`spec-seguranca.md`, "Limites").
3. **`execute(ctx, args)`.** `ctx.call` é o despachante. **Trava estrutural:** ferramenta com
   confirmação declarada não consegue despachar rota de escrita antes de o portão abrir; esquecer o
   portão vira `erro_interno`, nunca escrita (NexWei, `registro.ts`).
4. **Trilha:** se a ferramenta é de escrita, terminou bem e nenhuma rota chamada gravou em
   `audit_log`, grava `tool.write_executed` (só ids e contagens).
5. **`tool_call`:** uma linha, sem argumentos e sem resultado.
6. **Saída:** `textForModel(outcome)` tira caracteres invisíveis e de controle de todo texto e
   chave. O adaptador MCP devolve `{ content: [{ type: "text", text }], isError }`.

**(agentes) Simulação.** Com `principal.dryRun`, o passo 3 muda para toda ferramenta que não é
`read`: os argumentos são validados, `execute` **não roda**, nenhuma rota é chamada, nenhuma
confirmação nem aprovação é aberta, e a saída é `refused` / `simulado`, com o nome da ferramenta e
os argumentos aceitos. `tool_call` grava `outcome = simulated`. Leitura roda de verdade. O MCP e
o chat nunca montam um principal com `dryRun` (`docs/specs/agentes/spec-execucao.md`).

### Despachante

`ctx.call("rota", { params, query, body })`:

- Só as rotas declaradas pela própria ferramenta (o tipo `Route` já impede outra em compilação).
- Segmentos validados pelo tipo declarado (`uuid`, `int`); `.`, `/`, `\`, `?`, `#`, espaço e as
  formas codificadas são recusados, e no fim `url.pathname === caminho montado`.
- Monta `new Request(APP_URL + caminho, { method, headers: { accept, "content-type" }, body })`.
  **Nenhum cabeçalho do pedido original segue**: sem cookie, sem `Authorization`, sem `Origin`.
- Executa `runAs(principal, () => api.fetch(request))`, com tempo limite de 50 s (os aplicativos
  esperam cerca de 60 s).
- Resposta 2xx que não é JSON, ou maior que 2 MB, nunca volta: `resposta_grande_demais`.
- Erro: o corpo passa por lista positiva de chaves (`code`, `error`) e por `errors.ts`.

### Erros para o modelo (`errors.ts`)

Códigos estáveis, cada um com `dica`. A tabela parte dos códigos que a API do Bizu já devolve:

| Código da API | Código para o modelo | Dica |
|---|---|---|
| 400, 422 de validação | `entrada_invalida` | Corrija o campo indicado |
| 401, `EMAIL_NOT_VERIFIED`, `PHONE_UNVERIFIED` | `conta_pendente` | A pessoa precisa resolver na tela do sistema |
| 403 de `requirePermission`, `ASSISTANT_NOT_ALLOWED` | `sem_permissao` | Não tente outro caminho |
| `TENANT_SUSPENDED`, `TENANT_READ_ONLY`, `TENANT_2FA_REQUIRED` | `organizacao_bloqueada` | Diga o motivo à pessoa |
| `PLAN_LIMIT_REACHED` | `limite_do_plano` | Não repita; o owner decide |
| 404 | `nao_encontrado` | Liste de novo; nunca invente id |
| 409 (`PHONE_IN_USE`, `CUSTOMER_EMAIL_TAKEN`, `ALREADY_ASSIGNED`…) | o próprio código, em minúsculas | Conforme o caso |
| 429 | `limite_de_chamadas` | Espere e tente depois |
| 5xx, tempo esgotado | `erro_interno`, `tempo_esgotado` | Sem detalhe: nada do erro interno chega ao modelo |

## Confirmação

Duas chamadas com código de uso único (D12), nos termos do NexWei (MC-D12 a MC-D14):

1. **Sem `confirmacao`:** a ferramenta lê o alvo, monta o resumo (todo valor do produto por
   `quoted()`) e o portão devolve `refused` / `confirmacao_pendente`, com `resumo`, o código e a
   validade. **Nada é executado.**
2. **Com `confirmacao`:** consumo atômico (`UPDATE … WHERE used_at IS NULL AND expires_at > now()
   … RETURNING`). Falhou: `confirmacao_invalida`, sem dizer o motivo.

O código são 32 bytes aleatórios; no banco fica só o SHA-256, com a origem (`via`, `via_id`), a
ferramenta, o hash canônico dos argumentos (sem `confirmacao`) **e do estado que a
ferramenta leu**: se o registro mudou entre as duas chamadas, a confirmação não vale (fecha a
janela entre resumo e escrita; no NexWei isso foi retrabalho).

Matriz do Bizu (adaptada da 14.3 do NexWei):

| Ação | Confirmação |
|---|---|
| Consulta | nenhuma |
| Criar cadastro (cliente) | nenhuma; duplicata fica visível e o limite do plano é o da rota |
| Acrescentar (aplicar etiqueta, favoritar mensagem, assumir conversa sem dono) | nenhuma (`additive`) |
| Editar registro que já existe (atualizar cliente, renomear contato) | código, com antes e depois no resumo |
| Tirar algo de alguém ou mudar situação (transferir conversa, encerrar, remover etiqueta, desvincular contato) | código |
| Configurar (fase M8, fora da primeira versão: etiqueta, campo adicional, número) | código |
| Excluir de vez (fase M6) | trava própria + **aprovação da pessoa na tela do Bizu** (abaixo) |

**(agentes) Origem `agent`.** Com `via: "agent"`, vale a regra do chat, não a matriz acima: toda
`category: "write"` abre confirmação **sem código**, resolvida por `confirmByClick` com o clique
de uma pessoa, também as que a matriz dá como "nenhuma". Exceção única: a ferramenta `write` cujo
nome está em `access.autonomous` executa direto; `configure` e `delete` ignoram a lista. Pendência
aberta com `principal.unattended` vence em `AGENT_DECISION_TTL_HOURS`, e não em
`TOOL_CONFIRMATION_TTL_MIN` e `TOOL_APPROVAL_TTL_MIN`; a conferência do estado lido é a mesma.
Detalhe em `docs/specs/agentes/spec-execucao.md` e `spec-automacao.md`.

**O que a confirmação por código não garante:** que um humano leu. O modelo pode encadear as duas
chamadas. Por isso as ações que não toleram isso ficam fora (D11) ou, no caso da exclusão, saem do
alcance do modelo (D31); a aprovação do próprio aplicativo (`destructiveHint`) é a segunda camada.
No assistente nativo, o mesmo registro é consumido por um botão na conversa, e aí a garantia
existe (D22):

**Confirmação por clique (assistente de chat).** Com `via: "assistant"` o portão muda em três
pontos, todos no núcleo (`confirmation.ts`):

- Na primeira chamada, `requireConfirmation` grava o registro como sempre e devolve
  `confirmacao_pendente` com o `resumo` e o `confirmacao_id`, **sem o código**. O código é gerado
  e guardado em hash, e ninguém o conhece.
- `confirmacao` nos argumentos é sempre `confirmacao_invalida` nessa origem (o adaptador do chat
  nem expõe o campo ao modelo).
- `confirmByClick({ confirmationId, userId, tenantId, viaId, tool, args })` é o único consumo:
  atômico (de `pending` a `executing`, dentro de `TOOL_CONFIRMATION_TTL_MIN`, da mesma pessoa,
  organização e conversa), e em seguida roda a ferramenta com o portão aberto. A ferramenta relê
  o alvo, e o hash de argumentos e estado tem de bater. Quem chama é a rota de clique do chat,
  com sessão de cookie; ela recusa o principal e está na lista negra do despachante.
- **Toda escrita pede clique nessa origem.** Com `via: "assistant"`, `runTool` abre a
  confirmação de toda ferramenta `category: "write"`, também as que a matriz acima deixa sem
  confirmação (criar e acrescentar): o resumo é o que será feito, e o hash é o dos argumentos.
- **O registro tem desfecho:** `executing` vira `executed` ou `failed`, com o código. Só
  `executed` é lido como feito; `executing` vencido é "desfecho desconhecido", sem nova tentativa
  automática.

A origem `mcp` não muda: continua com o código de uso único e as duas chamadas.

### Exclusão: aprovação na tela (D31)

Decisão do proprietário (P3, 2026-12-24): a primeira versão exclui registros, com confirmação
reforçada **fora do alcance do modelo**. Código e "digite o nome" não servem: os dois são campos
que o modelo preenche (problema que o ZAP deixou aberto, 091 F4B-2). O que o modelo não alcança é
um clique da pessoa, com a sessão dela, na tela do Bizu.

1. O assistente chama, por exemplo, `excluir_cliente({ cliente_id })`. A ferramenta lê o alvo
   (`GET`), e `ctx.requestApproval` grava um pedido em `tool_approval` e devolve `refused` /
   `aprovacao_pendente`: o resumo (valores por `quoted()`), a validade e a frase fixa "a pessoa
   precisa aprovar em Assistentes → Aprovações, no Bizu". **Não há código na resposta e nada é
   excluído.** O endereço da tela é fixo, sem dado do registro. A frase depende da origem: no
   assistente de chat é "a pessoa decide no cartão desta conversa".
2. A pessoa abre `/app/configuracoes/assistentes` (aba "Aprovações"; o menu mostra um contador).
   Cada pedido mostra o aplicativo, a ação e o registro **lido agora pela rota de sempre**, com o
   mesmo aviso de impacto do diálogo de exclusão da tela (quantas conversas e mensagens saem
   junto). Botões **Excluir** e **Recusar**, um pedido por vez: não existe "aprovar todos".
3. **Excluir** chama `POST /api/me/assistants/approvals/:id/approve`, que chama
   `decideApproval({ approvalId, userId, tenantId, via, viaId, decision })` do núcleo
   (`approval.ts`). Todos os campos entram no `WHERE` do consumo: uma rota só decide pedido da
   própria origem. A função passa o pedido de `pending` a `executing` de forma atômica (dentro da
   validade, da mesma pessoa, com o estado do registro igual ao que o assistente leu) e executa a
   rota de `approval` **em processo, com a sessão de quem clicou** (o cookie do próprio pedido,
   `Origin` do app). É a mesma rota da tela: permissão, `read_only`, auditoria e efeitos são os
   dela, sem segunda implementação (D6). O pedido termina em `executed` ou em `failed`, com o
   código. A rota roda **sem principal**, e por isso a auditoria recebe `via` e `via_id` de quem
   pediu por `withAuditOrigin({ via, viaId })`, contexto que só a auditoria lê e que nunca
   autentica.
4. Se o assistente chamar a ferramenta de novo: pedido pendente devolve o mesmo `aprovacao_pendente`
   (não cria outro); `executed` devolve `ok` ("excluído por aprovação na tela"); `failed` devolve
   o erro, com o código; `executing` vencido devolve "desfecho desconhecido: confira o registro",
   sem repetir a exclusão; recusado ou vencido devolve `aprovacao_recusada`, e um pedido novo só
   depois de 10 minutos.

Regras:

- **A decisão é do núcleo, a rota é de cada adaptador (assistente de chat).** `decideApproval`
  serve toda origem; a rota e a tela acima são as do módulo MCP e só listam pedidos com
  `via = 'mcp'`. O assistente de chat tem a própria rota e mostra o pedido como cartão na conversa
  (`docs/specs/assistant-chat/spec-conversa.md`). Sem o módulo MCP, a exclusão pelo chat continua
  funcionando.
- Só **a pessoa da conexão** aprova. Nem o owner aprova por outro.
- A rota de aprovar exige sessão de cookie: recusa o principal (`ASSISTANT_NOT_ALLOWED`), está na
  lista negra do despachante e passa por `sameOrigin` e `blockWhileImpersonating`.
- Validade de `TOOL_APPROVAL_TTL_MIN` (padrão 15); até 5 pedidos pendentes por `budgetKey` (a conexão; no
  assistente de chat, a pessoa mais a organização);
  `hourlyLimit: 20` nas ferramentas de exclusão.
- Três travas antes do pedido existir: o teto da organização (`delete_enabled`, ligado pelo owner
  com a senha), a conexão (`delete_enabled`, marcado no consentimento) e o escopo `mcp:delete`.
- O risco que sobra é o cansaço de aprovar. Por isso a tela mostra o registro real e o impacto,
  um por vez, e o pedido vence rápido.

**Registros que a primeira versão exclui** (são os cadastros do tenant que têm rota de exclusão e
que a pessoa já exclui na tela com a mesma permissão):

| Ferramenta | A pessoa executa | Permissão | O que sai junto |
|---|---|---|---|
| `excluir_cliente` | `DELETE /api/customers/:id` | `customer:delete` | A ficha, os contatos vinculados com conversas, mensagens e mídia, os pedidos de verificação de telefone e o acesso ao portal (`src/lib/tenant/customer-deletion.ts`) |
| `excluir_etiqueta` | `DELETE /api/tags/:id` | `tag:manage` | A etiqueta sai de todos os clientes; a rota devolve de quantos |
| `excluir_campo_adicional` | `DELETE /api/custom-fields/:id` (com o `confirm` que a rota já exige) | `custom_field:manage` | Os valores do campo em todos os clientes |

**Não entram**, nem com aprovação: exclusão com carência da LGPD (conta, organização:
`/api/tenant/deletion*`, `/api/me`), exclusão de organização, usuário ou pessoa do portal pelo
`/admin`, remover pessoa da equipe, papel, convite, número de WhatsApp, arquivo, mensagem e
conversa avulsas. O conjunto da plataforma é só leitura.

## Conjuntos, travas e seleção

| Conjunto | Conteúdo | Dado pessoal de terceiros |
|---|---|---|
| `basico` | Contexto da conexão, plano e uso, equipe (nome e papel), etiquetas, campos adicionais, números de WhatsApp (nome, tipo, situação) | não; sempre ligado |
| `clientes` | Clientes e o que se aplica a eles | **sim**: exige o interruptor do owner |
| `atendimento` | Conversas, mensagens e contatos do WhatsApp | **sim**: exige o interruptor do owner |
| `organizacao` | Organização, assinatura, faturas e auditoria (só consulta) | não |
| `plataforma` | Só para a conexão da plataforma: resumo, organizações, planos e usuários do `/admin`, **só consulta** | sim, das contas da plataforma (nome e e-mail); nunca os clientes dos owners |
| `portal` | **(assistente de chat)** Só para o principal de portal: o contexto e o cadastro da própria pessoa, **só consulta**. Nenhuma conexão MCP o vê | sim, só o da própria pessoa que conversa |
| `conhecimento` | **(agentes)** Bases de conhecimento da organização: listar e buscar trechos, **só consulta**. Nasce desligado nas conexões MCP | depende do que a organização enviou; o texto é de terceiros para o modelo |

`selectTools(TOOLS, access)` devolve a ferramenta quando **tudo** vale: o conjunto está em
`access.sets`; a trava da categoria está aberta (`read` não tem trava); `scope` é o da conexão
(conexão de organização nunca vê `plataforma` nem `portal`, conexão da plataforma só vê
`plataforma`, e o principal de portal só vê `portal`); a pessoa tem a `permission`. O que não passa não é registrado naquele pedido: some da lista, e
chamar pelo nome responde "ferramenta desconhecida".

**(agentes)** Dois filtros a mais, que só restringem: com `access.only`, a ferramenta precisa
estar na lista; com `access.audience = "external"`, precisa ser `external`. O MCP não preenche
nenhum dos dois; o chat preenche só `only`, e só em conversa com agente.

`access` é montado pelo adaptador a cada pedido como a **interseção** de: o que a pessoa marcou na
conexão; o teto da organização agora; os escopos do token; a feature do plano; e, para os conjuntos
com dado pessoal, o interruptor. Nada num parâmetro da conexão libera algo: só restringe. Pedir
acima do teto no consentimento é **recusado, não aparado**.

Conjunto novo em projeto derivado: uma linha em `sets.ts` e uma migration que amplia o `CHECK`
(`sets.test.ts` compara a lista do código com a do SQL).

## Catálogo inicial

Sobre o que o Bizu já tem. Permissão é a que a rota exige hoje (`tech/21-tenant-rbac.md`).

### `basico` (M2)

| Ferramenta | Faz | Rota | Permissão |
|---|---|---|---|
| `contexto_da_conexao` | Organização, papel da pessoa, aplicativo, o que a conexão pode e as áreas ligadas. "Chame primeiro" | `GET /api/me` | – |
| `ler_plano_e_uso` | Plano, estado da assinatura, limites e uso | `GET /api/me` | – |
| `listar_equipe` | Pessoas da equipe: nome e papel (sem e-mail, telefone ou convites) | `GET /api/team` | – |
| `listar_etiquetas` | Etiquetas com cor e uso | `GET /api/tags` | `customer:read` |
| `listar_campos_adicionais` | Definições dos campos adicionais (rótulo, tipo, opções) | `GET /api/custom-fields` | `customer:read` |
| `listar_numeros_de_whatsapp` | Números conectados: nome, tipo e situação (nunca credencial, QR ou webhook) | `GET /api/channels` | `channel:read` |

### `clientes` (M3 consulta, M5 edição, M6 exclusão)

| Ferramenta | Categoria | Rota | Permissão | Confirmação |
|---|---|---|---|---|
| `buscar_clientes` | read | `GET /api/customers` | `customer:read` | – |
| `ler_cliente` | read | `GET /api/customers/:id` | `customer:read` | – |
| `criar_cliente` | write | `POST /api/customers` | `customer:create` | nenhuma |
| `atualizar_cliente` | write | `GET` + `PATCH /api/customers/:id` | `customer:update` | código |
| `aplicar_etiqueta_no_cliente` | write, `additive` | `PUT /api/customers/:id/tags/:tagId` | `customer:update` | nenhuma |
| `remover_etiqueta_do_cliente` | write | `DELETE /api/customers/:id/tags/:tagId` | `customer:update` | código |
| `excluir_cliente` | delete | lê `GET /api/customers/:id`; a pessoa executa o `DELETE` | `customer:delete` | aprovação na tela |
| `excluir_etiqueta` | delete | lê `GET /api/tags`; a pessoa executa `DELETE /api/tags/:id` | `tag:manage` | aprovação na tela |
| `excluir_campo_adicional` | delete | lê `GET /api/custom-fields`; a pessoa executa `DELETE /api/custom-fields/:id` | `custom_field:manage` | aprovação na tela |

- `atualizar_cliente` aceita **só** nome, observações e campos adicionais. **Não aceita telefone**
  (a rota abriria o pedido de troca, que envia um link de verificação por WhatsApp: ação de
  saída), **nem e-mail** (trocar desfaz o acesso da pessoa ao portal), **nem situação** (sair de
  `active` corta o acesso na hora). Essas três mudanças são da tela.
- `criar_cliente` aceita nome, telefone, e-mail, documento, observações, etiquetas e campos
  adicionais. Não envia nada: o telefone informado pela equipe nasce valendo (`phoneVerifiedVia:
  "team"`), e o convite ao portal é outra rota, proibida.
- `remover_etiqueta_do_cliente` usa `DELETE`, mas é `write`: entra na lista nominal
  `DELETE_OUTSIDE_DELETE` de `define-tool.ts`, com o motivo, como no NexWei.
- Saída: documento (CPF ou CNPJ) mascarado; nome, observações e valores de campos adicionais em
  `third_party_content`; 20 por página (o tamanho da rota).

### `atendimento` (M4 consulta, M5 edição)

| Ferramenta | Categoria | Rota | Permissão | Confirmação |
|---|---|---|---|---|
| `listar_conversas` | read | `GET /api/inbox/conversations` | `inbox:read` | – |
| `ler_conversa` | read | `GET /api/inbox/conversations/:id` | `inbox:read` | – |
| `ler_mensagens` | read | `GET /api/inbox/conversations/:id/messages` | `inbox:read` | – |
| `listar_conversas_do_contato` | read | `GET /api/inbox/conversations/:id/related` | `inbox:read` | – |
| `contar_nao_lidas` | read | `GET /api/inbox/unread` | `inbox:read` | – |
| `assumir_conversa` | write, `additive` | `POST …/conversations/:id/claim` | `inbox:reply` | nenhuma |
| `atribuir_conversa` | write | `GET /api/inbox/assignees` + `POST …/:id/assign` | `inbox:assign` | código |
| `mudar_situacao_da_conversa` | write | `POST …/conversations/:id/status` | `inbox:reply` | código |
| `favoritar_mensagem` | write, `additive` | `PUT /api/inbox/messages/:id/favorite` | `inbox:reply` | nenhuma |
| `renomear_contato` | write | `PATCH /api/inbox/contacts/:id` | `inbox:reply` | código |
| `vincular_contato_a_cliente` | write | `GET …/contacts/:id/candidates` + `POST …/contacts/:id/link` | `inbox:reply` e `customer:update` | código |
| `salvar_contato_como_cliente` | write | `POST /api/inbox/contacts/:id/customer` | `inbox:reply` e `customer:create` | nenhuma |

- A visibilidade por pessoa não muda: as rotas já passam por `visibleConversation(actor)`, e o que
  a pessoa não vê é 404 (`tech/30-caixa-de-entrada.md`).
- Texto de mensagem, nome do perfil do WhatsApp e nome dado ao contato saem sempre em
  `third_party_content`. Mídia não sai: a mensagem diz só o tipo ("imagem", "áudio").
- `ler_mensagens` devolve no máximo 50 por chamada e 2.000 caracteres por mensagem, com aviso de
  corte.
- Marcar como lida (`…/read`) não é ferramenta: ler pelo assistente não pode apagar o aviso de não
  lida da tela.

### `organizacao` (M3)

| Ferramenta | Rota | Permissão |
|---|---|---|
| `ler_organizacao` | `GET /api/tenant` | – |
| `ler_assinatura` | `GET /api/billing/subscription` | `billing:read` |
| `listar_faturas` | `GET /api/billing/invoices` | `billing:read` |
| `listar_auditoria` | `GET /api/audit` | `audit:read` |

### `plataforma` (M7; decisão do proprietário, P2)

Conjunto único da **conexão da plataforma**: só consulta, só `platform_owner`, com 2FA ligado
(`spec-autorizacao.md`, "Conexão da plataforma").

| Ferramenta | Rota | Sai |
|---|---|---|
| `ler_resumo_da_plataforma` | `GET /api/admin/overview` | Contagens. "Chame primeiro" |
| `listar_organizacoes` | `GET /api/admin/tenants` | Nome, situação, plano, datas |
| `ler_organizacao_da_plataforma` | `GET /api/admin/tenants/:id` | O mesmo, com assinatura e uso dos limites |
| `listar_planos` | `GET /api/admin/plans` | Planos, preços, limites e features |
| `listar_usuarios_da_plataforma` | `GET /api/admin/users` | Nome, e-mail, papel de plataforma, situação, organizações |
| `ler_usuario_da_plataforma` | `GET /api/admin/users/:id` | O mesmo, com o papel em cada organização |

- Projeção por lista branca, como em todo o catálogo: **sem** telefone, sessões, 2FA, motivo de
  banimento em texto livre e anotações da plataforma (etiquetas e campos de organização).
- **Não alcança os clientes dos owners:** `/api/admin/portal-users/*` e `/api/admin/inbox/*` não
  estão em `PLATFORM_READABLE`, e nenhuma rota da lista lê `customer`. Um teste percorre as rotas
  da lista e falha se alguma tocar `customer`, `chat_contact`, `conversation` ou `message`.
- Fora também: auditoria da plataforma, webhooks, liberação de telefone, configurações, retenção
  e canais. Entram em spec própria, se o proprietário pedir.
- Nenhuma escrita: suspender, banir, trocar plano, editar e excluir seguem só na tela.

Total da primeira versão: 37 ferramentas (23 de consulta, 11 de escrita, 3 de exclusão).

### `portal` (assistente de chat, fase AC8 de lá)

Fora do MCP (D23). Declaradas pela spec do assistente de chat, no mesmo registro:

| Ferramenta | Rota | Sai |
|---|---|---|
| `contexto_do_portal` | `GET /api/portal/customer` | Nome da organização, nome da pessoa e situação, mais o que o assistente do portal pode. "Chame primeiro" |
| `ler_meu_cadastro` | `GET /api/portal/customer` | O cadastro da própria pessoa naquela organização: nome, e-mail, telefone, situação e o documento mascarado |

Com elas o registro tem 39 ferramentas; o MCP continua expondo 37.

### `conhecimento` (agentes, fase KB2 de lá)

Declaradas pela spec dos agentes (`docs/specs/agentes/spec-conhecimento.md`), no mesmo registro.
Só existem com o módulo `knowledge`:

| Ferramenta | Rota | Sai |
|---|---|---|
| `listar_bases_de_conhecimento` | `GET /api/knowledge/bases` | Nome e descrição das bases que a pessoa (ou a versão do agente) alcança |
| `buscar_na_base_de_conhecimento` | `GET /api/knowledge/search` | Trechos mais próximos da pergunta, com o documento de origem, por `thirdParty()`. Falha de busca é erro, não lista vazia. `external: true` |

Com elas o registro tem 41 ferramentas. O MCP as expõe quando a conexão tem o conjunto
`conhecimento`: até 39 expostas. **(agentes)** A tela "Assistentes" oferece o conjunto a toda
conexão, nova ou já existente, sempre desligado: nenhuma conexão o ganha sem a pessoa ligar
(decisão PA13 de `docs/specs/agentes/prd.md`).

### Fase M8, desenhada e fora da primeira versão (P3)

- `configure`: `criar_etiqueta`, `atualizar_etiqueta`, `criar_campo_adicional`,
  `atualizar_campo_adicional`, `reordenar_campos_adicionais`, `renomear_numero_de_whatsapp`,
  `definir_numero_padrao`. O proprietário não pediu para a primeira versão.

### O que nunca vira ferramenta sem spec própria

Lista negra em `define-tool.ts` (`BLOCKED_ROUTES`), por padrão de caminho e método. Declarar uma
rota daqui faz o sistema não subir.

| Padrão | Por quê |
|---|---|
| `POST /api/inbox/conversations`, `POST …/conversations/:id/messages`, `…/retry`, `…/transfer`, `…/templates`, `…/media*`, `/api/inbox/events` | Enviar WhatsApp, iniciar conversa, mídia, fluxo SSE: saída para terceiros (D11) |
| `/api/customers/:id/invite`, `/api/customers/import*`, `…/phone-change`, `…/team-link` | E-mail de convite, entrada em massa, link de verificação por WhatsApp, vínculo que decide o que uma remoção apaga |
| Todo `DELETE` de registro (`/api/customers/:id`, `/api/tags/:id`, `/api/custom-fields/:id` e os demais) | O modelo nunca exclui: só a pessoa, pela aprovação na tela (D31). Os três citados estão em `APPROVABLE_ROUTES`; o resto, em lugar nenhum |
| `/api/team/*` e `/api/roles/*` (escrita), `/api/invitations/*` | Escalada de privilégio e e-mail de convite (D13) |
| `/api/billing/*` (escrita) | Cobrança |
| `/api/tenant` (escrita), `/api/tenant/security`, `/api/tenant/support-grant`, `/api/tenant/deletion*` | Propriedade, segurança, consentimento do suporte, exclusão LGPD |
| `/api/me/*` (escrita), `/api/me/sessions*`, `/api/me/export`, `/api/avatars/*` | Conta, sessões, exportação e exclusão LGPD |
| `/api/phone-verifications*` | Liberação de telefone sem prova de posse |
| `/api/files*` | Arquivos |
| `/api/channels/*` (escrita) e toda rota de módulo de canal (`whatsapp-cloud`, `whatsapp-qr`, `qr`, `pair`, `webhook`, `verification-template`) | Credenciais e pareamento (D13) |
| `/api/admin/*`, menos os `GET` de `PLATFORM_READABLE` | Plataforma: só a leitura listada, e só para a conexão da plataforma (D24) |
| `/api/portal/*`, menos os `GET` de `PORTAL_READABLE` | Portal (D23): só a leitura listada, e só para o principal de portal do assistente de chat |
| `/api/auth/*`, `/api/auth-ext/*`, `/api/webhooks/*`, `/api/assistants/*`, `/api/me/assistants/*` (inclusive as aprovações), `/api/admin/assistants/*`, `/api/mcp` | Autenticação, webhooks, a configuração do próprio MCP e a aprovação de exclusão |
| `/api/ai/*`, `/api/admin/ai/*`, `/api/portal/ai/*` **(assistente de chat)** | O próprio chat: conversas (privadas da pessoa), os cliques de confirmação e de aprovação, chaves de provedor, catálogo de modelos |
| `/api/agents/*`, `/api/admin/agents/*`, `/api/knowledge/*` menos `GET /api/knowledge/bases` e `GET /api/knowledge/search`, `POST /api/inbox/conversations/:id/agent/return` **(agentes)** | O agente não se reconfigura: definição, versão, gatilho, autonomia, decisão de pendência, base, documento, exemplo e avaliação são só da pessoa, na tela |

Segunda barreira, sem lista: `blockWhileImpersonating` nega o principal, e `requirePlatform` só o
aceita em `GET`, na conexão da plataforma (`spec.md`, "Pontos de contato").

O teste de registro escreve **à mão** os nomes de todas as ferramentas, por conjunto e por trava:
ferramenta nova sem tocar no teste falha, e o diff do teste é o que o revisor lê.

## Contrato portátil

O `input` de toda ferramenta precisa virar um JSON Schema que valha nos aplicativos MCP e no
tool-calling dos cinco provedores decididos para as próximas specs (D28). Fontes conferidas em
2026-12-24: Anthropic (regras de schema de saída estruturada e definição de ferramentas), OpenAI
(function calling e structured outputs), xAI, Gemini, OpenRouter, a especificação MCP `2026-07-28`
e `z.toJSONSchema` do Zod 4. Endereços em `spec-plano.md`, "Fontes".

O que cada um impõe, no resumo que decide as regras:

| Restrição | Quem impõe |
|---|---|
| Raiz `type: "object"`, sem união na raiz | todos |
| `additionalProperties: false` | modo estrito da OpenAI e da Anthropic; o xAI é sempre estrito |
| Todo campo em `required` (opcional vira `["tipo","null"]`) | modo estrito da OpenAI |
| Sem `oneOf` | modo estrito da Anthropic (400); o Gemini converte em `anyOf` |
| Sem `allOf`, `not`, `if/then/else` | OpenAI; Anthropic |
| Sem recursão | Anthropic; risco de 400 no Gemini |
| Sem mapa (`additionalProperties` com schema) | Anthropic e OpenAI no modo estrito |
| Sem `minimum`/`maximum`; `minItems` só 0 ou 1; `minLength`/`maxLength` ignorados | modo estrito da Anthropic |
| `format`: só `date-time`, `date` e `time` valem em todos; `uri` não vale na OpenAI nem no Gemini | OpenAI, Gemini |
| Até 20 ferramentas estritas, 24 parâmetros opcionais e 16 com união por requisição em parte dos modelos | Anthropic |
| Nome até 64, letras, números e `_` | OpenAI, Anthropic |
| OpenRouter repassa no formato da OpenAI e não documenta o que transforma: vale a regra do provedor de destino | OpenRouter |

O que o Zod 4 faz e importa aqui (conferido rodando a versão instalada no NexWei, 4.6.2):
`.optional()` tira o campo de `required`; `.default()` torna o campo obrigatório no modo `output`;
`z.discriminatedUnion` gera `oneOf`; `z.record` gera mapa; `z.uuid()`, `z.email()` e `z.iso.*`
geram `format` **e** um `pattern` longo; `.refine()` e `.transform()` somem ou lançam;
`z.coerce` não aparece no schema.

### Regras de autoria

`assertPortable` (em `portable-schema.ts`) aplica todas ao carregar; violação não sobe.

1. Raiz e objetos aninhados em `z.strictObject`.
2. **Campo opcional é `.optional()`, nunca `.nullable()` nem `.default()`.** Ausente e `null`
   significam o mesmo; o padrão é aplicado no `execute`. Para "apagar um valor", um campo
   explícito (por exemplo `limpar: ["observacoes"]`, array de enum).
3. Sem união: nada de `z.union`, `z.discriminatedUnion`, `z.intersection`. Variante vira outra
   ferramenta ou um campo enum.
4. Sem `z.record`, `z.map`, `z.set`, `z.tuple`, `z.lazy`, `z.date`, `z.bigint`, `.transform`,
   `.refine`, `.superRefine`, `z.coerce`, `z.custom`. Chave dinâmica vira array de `{ chave, valor }`
   (é assim que `criar_cliente` recebe campos adicionais: `{ campo_id, valor }` com o valor em
   texto, convertido no `execute` pelo tipo do campo; valor de tipos variados seria união).
5. Id é `idField()` (`z.string().length(36)`), nunca `z.uuid()`: sem `pattern` repetido (no NexWei,
   45 campos com ~90 bytes cada). A forma do id é conferida pela rota (`validId`).
6. Data é `dateField()` (`z.iso.date()` ou `z.iso.datetime()`), com o `pattern` que o Zod junta
   removido na conversão.
7. Enum só de strings, até 50 valores, sem dois que diferem só por maiúscula.
8. Até 4 níveis de profundidade e até 16 campos por ferramenta; no máximo 8 opcionais.
9. Limite que importa ao modelo aparece **também** no `.describe()` ("1 a 50"), porque parte dos
   provedores ignora ou recusa `minimum`, `maximum` e `maxLength`.
10. Só palavras padrão de JSON Schema: sem chave extra em `.meta()`, sem `examples`.
11. Descrição em todo campo e na ferramenta.
12. Sem parâmetros: `input: {}`.

### Conversão

```ts
z.toJSONSchema(z.strictObject(input), {
  target: "draft-2020-12", io: "input", unrepresentable: "throw", cycles: "throw", reused: "inline",
});   // depois: remove `$schema` e o `pattern` gerado junto de `format`
```

- `tool.jsonSchema`: o resultado acima. É o `inputSchema` do MCP, que aceita JSON Schema 2020-12
  com raiz objeto e mantém `minimum`, `maximum`, `maxLength` e `maxItems`.
- `toStrictJsonSchema(tool)`: derivado mecânico para provedor em modo estrito: todo campo em
  `required`, opcional como `["tipo","null"]`, sem `minimum`, `maximum`, `maxItems`, `minLength`,
  `maxLength`. A regra 2 é o que torna essa derivação segura. **Quem usa e quando é da spec do
  assistente** (lá, C25: modo estrito desligado por padrão, e a função fica para o provedor que
  exigir); aqui ficam a função e o teste que prova que ela vale para todo o catálogo.
- A validação que vale é sempre a do Zod, no `runTool`, e de novo a da rota. O schema de fio é
  estrutura, não defesa.

Fica para a spec do assistente: quantas ferramentas vão por requisição a cada provedor (o teto
prático é 20), modo estrito ligado ou não por provedor, e `provider.require_parameters` no
OpenRouter.

## Peso da lista de ferramentas

Medição em bytes do JSON de nome, título, descrição, schema e anotações, com a régua conservadora
de 3,5 bytes por token (a do NexWei). Travado em `src/lib/tools/registry.test.ts`:

| Medida | Teto |
|---|---|
| `basico` | 2.500 tokens |
| Cada conjunto, só consulta | 3.000 tokens |
| Cada conjunto, com todas as travas | 5.000 tokens |
| Conexão completa de organização na primeira versão (os quatro conjuntos; consulta, edição e exclusão) | 11.000 tokens |
| Conexão da plataforma (`plataforma`) | 2.500 tokens |
| Descrição de ferramenta | 350 caracteres |

Referência: no NexWei cada ferramenta de consulta pesa cerca de 300 tokens, e três quartos do
peso estão no schema de entrada, não na descrição. O que tirou bytes lá, e já nasce assim aqui:
texto curto e único no campo de confirmação (`confirmationField`), id sem `pattern` e campo raro
em ferramenta própria. Encurtar descrição rendeu pouco e custou precisão.

Ponto a medir em M0: Claude documenta o limite do resultado (~150.000 caracteres), não o da
lista; ChatGPT e Grok não documentam nenhum. Há relato de terceiros, sem confirmação da OpenAI, de
teto de 5.000 tokens para a lista inteira no ChatGPT. Se confirmar, o `basico` com um conjunto de
consulta precisa caber nesse número, e o guia manda ligar menos áreas no ChatGPT.

Os tetos são do template. O projeto derivado vai crescer o catálogo: o teto que ele não deve
passar é o da **conexão típica** (o `basico` e os três maiores conjuntos em 15.000 tokens, a medida
do NexWei), e mudar teto é decisão registrada na SPEC da feature. Ferramenta nova no `basico`
aparece em toda conexão viva no dia do deploy, sem novo consentimento: só entra ali o que não tem
dado pessoal.

## Ferramenta nova em projeto derivado

O caminho inteiro, para a receita em `docs/context/receitas.md`:

```ts
// src/lib/tools/catalog/pedidos.ts
export const listarPedidos = defineTool({
  name: "listar_pedidos",
  set: "pedidos",
  category: "read",
  permission: "order:read",
  title: "Listar pedidos",
  description: "Lista os pedidos da organização, do mais novo para o mais antigo, com situação e total. Não altera nada.",
  input: {
    situacao: z.enum(["aberto", "pago", "cancelado"]).optional().describe("Filtra pela situação."),
    pagina: pageField(),
  },
  routes: { pedidos: { method: "GET", path: "/api/orders" } },
  async execute(ctx, args) {
    const response = await ctx.call("pedidos", { query: { status: args.situacao, page: args.pagina } });
    if (!response.ok) return response.failure;
    return ok(pickList(response.data, "orders", ["id", "status", "totalCents", "createdAt"]));
  },
});
```

Mais: o conjunto em `sets.ts` (e a migration do `CHECK`), a linha em `catalog/index.ts`, o nome no
teste de registro e um teste da ferramenta com `testing.ts`. Nada de autorização, servidor ou tela.

## Tabelas do núcleo de ferramentas

| Tabela | Colunas principais | Observações |
|---|---|---|
| `tool_confirmation` | `id`, `tenant_id`, `via`, `via_id`, `user_id`, `tool`, `token_hash` (único), `arguments_hash`, `status` (`pending`, `executing`, `executed`, `failed`, `refused`, `expired`), `outcome_code`, `expires_at`, `used_at`, `created_at` | Tenant, `enableRLS()` + `tenantPolicy()`. Sem argumentos nem resumo. Podada no `maintenance.prune` (vencidas há mais de 1 dia) |
| `tool_approval` | `id`, `tenant_id`, `via`, `via_id`, `user_id`, `tool`, `target_type`, `target_id`, `state_hash`, `status` (`pending`, `executing`, `executed`, `failed`, `refused`, `expired`), `outcome_code`, `expires_at`, `decided_at`, `created_at` | Tenant, RLS. Guarda **só ids**: o nome e o impacto são lidos na hora de mostrar. Único parcial em (`via_id`, `tool`, `target_id`) com `status = 'pending'`. Podada junto com `tool_confirmation` |
| `tool_call` | `id`, `tenant_id` (nulo na conexão da plataforma), `via`, `via_id`, `user_id` (nulo no portal), `portal_user_id` (só no portal; `CHECK`: nunca os dois), `tool`, `category`, `outcome` (`ok`, `refused`, `error` e, **(agentes)**, `simulated`), `code`, `duration_ms`, `run_id` (**(agentes)**, anulável, sem FK; vem de `principal.run.runId`), `created_at` | `scopedPolicy` (tenant ou plataforma, como `file`). **Sem argumentos e sem resultado.** Índice `(tenant_id, via_id, created_at desc)`. Vida: `TOOL_CALL_RETENTION_DAYS` |

`via` tem `CHECK` com `mcp`, `assistant`, `agent`; `via_id` não tem FK (aponta para tabelas de
módulos diferentes), e a exclusão é feita por quem revoga ou apaga a origem.
