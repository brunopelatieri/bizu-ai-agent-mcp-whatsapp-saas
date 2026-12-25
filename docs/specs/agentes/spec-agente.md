# SPEC, parte 1: o agente (definição, versões e cadastro)

- **Índice:** `spec.md`. **Fases:** AG1 (cadastro), AG6 (modelos da plataforma, agentes em
  código e caminho do desenvolvedor).
- **Pasta:** `src/lib/agents/`. Como roda: `spec-execucao.md`.

## Arquivos

| Arquivo | Responsabilidade |
|---|---|
| `definition.ts` | O tipo `AgentDefinition`, o schema Zod (compartilhado com a tela em `src/lib/schemas/agent.ts`) e `definitionHash` |
| `agent-store.ts` | **Único** leitor e escritor de `agent` e `agent_version` |
| `settings-store.ts` | Único leitor e escritor de `agent_tenant_setting` e da chave `agents` de `platform_setting` |
| `validate.ts` | Validação ao salvar e ao publicar: ferramentas, modelo, bases, sub-agentes, ciclo, alcance |
| `reach.ts` | Alcance efetivo: as ferramentas da versão e as de leitura dos sub-agentes, com a categoria de cada uma |
| `define-agent.ts`, `catalog/*.ts` | Agentes em código (`defineAgent`) e a descoberta por `import.meta.glob` |
| `usage-store.ts` | Limites do plano do módulo (`agents`, `agent_runs_month`, `agent_triggers`, `agent_replies_month`), com ausente valendo 0. Os dois limites de `knowledge` são lidos pelo módulo de lá |
| `limits.ts` | Constantes de código |
| `terms.ts` | Versão e texto-modelo do termo de uso dos agentes |

## O que é um agente

Um agente é uma **definição guardada**. Ele não tem conta, senha, papel nem sessão. Quando
roda, roda com o principal de uma pessoa (`spec-execucao.md`).

```ts
export type AgentDefinition = {
  instructions: string;              // até 16.000 caracteres
  model: string | null;              // "provedor:id" de ai_model; null = padrão da organização
  params: {
    temperature?: number;            // 0 a 1
    maxOutputTokens?: number;        // até AI_MAX_OUTPUT_TOKENS
    reasoning?: "off" | "low" | "medium" | "high";   // só em modelo com a capacidade
  };
  toolSets: ToolSetId[];             // conjuntos do registro (basico, clientes, …, conhecimento)
  tools: string[];                   // nomes avulsos, além dos conjuntos
  excludeTools: string[];            // nomes tirados dos conjuntos
  knowledgeBaseIds: string[];        // até 5 bases da organização
  subagents: {
    agentId: string;                 // outro agente da mesma organização, publicado
    alias: string;                   // vira o nome da ferramenta: delegar_<alias>
    description: string;             // o que o modelo lê para decidir delegar
  }[];                               // até 8
  limits: {
    maxSteps: number;                // 1 a AGENT_MAX_STEPS
    budgetMicroUsd: number | null;   // null = AGENT_RUN_BUDGET_USD; nunca acima dele
    timeoutS: number | null;         // null = AGENT_RUN_TIMEOUT_S; nunca acima dele
  };
  surfaces: ("chat" | "action" | "trigger")[];   // onde a versão pode rodar
  audience: "internal" | "external"; // com quem fala: a equipe, ou um terceiro (A19)
  subject: "customer" | "conversation" | null;   // o registro que a execução recebe como contexto
  input: { label: string; placeholder?: string } | null;   // o que o botão de ação pede
  reply: {                           // só com audience = external (spec-automacao.md)
    disclosure: string;              // identificação obrigatória, até 200 caracteres
    allowedLinkHosts: string[];      // hosts que a resposta pode citar, por igualdade (até 20)
    allowedContacts: string[];       // telefones, e-mails, CPF, CNPJ e chaves Pix que a resposta pode citar (até 20)
    maxChars: number;                // até 1.000
    handoffMessage: string | null;   // texto fixo enviado ao passar para uma pessoa, até 300 caracteres
  } | null;
};
```

Regras da definição:

- **Sem id de modelo no código** (chat, C4). O modelo é uma referência do catálogo `ai_model`,
  com `kind = chat`, `enabled` e, com a chave da plataforma, preço cadastrado. `resolveModel`
  decide na hora de rodar; modelo desligado depois da publicação faz a execução falhar com
  `AI_MODEL_UNAVAILABLE`, sem trocar por outro.
- **Ferramenta é citada por nome.** O agente nunca descreve ferramenta, não muda o contrato
  dela e não cria ferramenta. O nome que não está no registro não é oferecido (A7).
- **`audience = external` fecha a definição:** não aceita `toolSets` além de `conhecimento`,
  não aceita `tools`, não aceita sub-agentes e só aceita `surfaces: ["trigger"]`. As bases
  citadas precisam ser `external`, e `reply` é obrigatório. É validação, e o núcleo impõe de
  novo na execução (A19). Em gatilho `inbox_reply`, quem fixa a audiência é o executor, não
  este campo (`spec-automacao.md`).
- **Instruções não são segredo.** Quem tem `agent:read` as lê. A tela avisa para não pôr senha
  nem chave nelas, e `validate.ts` recusa texto que pareça credencial, com `findCredentials`
  de `src/lib/privacy/patterns.ts`.

### Padrões de texto sensível (`src/lib/privacy/patterns.ts`)

Arquivo **novo, do núcleo**, sem dependência de módulo nenhum. O logger do projeto **não**
serve para isto: ele esconde campos pelo nome (`document`, `token`, `phone`), e
`scrubMessage` só troca e-mails; nenhum dos dois acha CPF, cartão ou chave em texto livre
(conferido em `src/lib/logger.ts` e `src/lib/observability.ts`).

| Função | Acha | Quem usa |
|---|---|---|
| `findCredentials(text)` | Bloco de chave privada PEM, JWT, `Bearer` seguido de token, prefixos conhecidos de chave de API, endereço com `usuário:senha@`. Lista fechada no arquivo | `validate.ts` (instruções), importação de exemplos |
| `findPersonalData(text)` | CPF e CNPJ com dígito verificador válido, cartão pelo algoritmo de Luhn, e-mail, telefone | `pii_flags` dos documentos da base e dos exemplos (só aviso) |
| `maskSensitive(text)` | Troca por `[oculto]` o que `findCredentials` acha, mais CPF, CNPJ e cartão | A cópia **exibida** do conteúdo de execução (`spec-execucao.md`) |

Regras: cada padrão tem teste com casos que batem e que não batem
(`src/lib/privacy/patterns.test.ts`); expressão regular com limite de tamanho de entrada, para
não travar em texto hostil; é detecção por padrão, **não** garantia, e a tela nunca diz "sem
dado pessoal", só "nenhum sinal encontrado".

## Modelo de dados

Uma migration Drizzle por fase. Tabelas com `enableRLS()` e `FORCE ROW LEVEL SECURITY` em
migration manual, como o projeto exige.

### `agent`

Registro fino. `scopedPolicy` (organização, ou plataforma quando `tenant_id` é nulo).

| Coluna | Tipo | Observações |
|---|---|---|
| `id` | uuid | |
| `tenant_id` | uuid, nulo | Nulo: **modelo da plataforma** (A23). `ON DELETE CASCADE` |
| `slug` | text | Único por organização (índice parcial para a plataforma). Minúsculas, números e hífen |
| `name`, `description` | text | Até 80 e 300 caracteres |
| `status` | text | `draft` (nunca publicado), `published`, `archived` |
| `active_version_id` | uuid, nulo | A versão que vale. Nula em `draft` |
| `draft` | jsonb | A `AgentDefinition` em edição. Sempre presente |
| `draft_updated_at`, `draft_updated_by` | | |
| `draft_base_version` | integer, nulo | De qual versão o rascunho partiu; serve ao aviso "há versão mais nova" |
| `template_agent_id`, `template_version` | uuid e integer, nulos | De qual modelo a cópia saiu. Sem FK: o modelo pode ser apagado |
| `autonomous_tools` | text[] | Ferramentas `write` liberadas para rodar sem pessoa. Vazio por padrão. Só o owner escreve (A15) |
| `auto_reply_allowed` | boolean | Liberação do owner para a resposta automática. `false` por padrão |
| `autonomy_updated_at`, `autonomy_updated_by` | | |
| `created_by`, `created_at`, `updated_at` | | `created_by` com `ON DELETE SET NULL` |

`autonomous_tools` e `auto_reply_allowed` ficam na linha do agente, **fora da versão**, de
propósito: quem publica uma versão não mexe na autonomia, e quem mexe na autonomia é só o owner.

### `agent_version`

Imutável: gatilho de banco recusa `UPDATE` (a exceção é a anonimização de `published_by`).

| Coluna | Observações |
|---|---|
| `id`, `agent_id` (`CASCADE`), `tenant_id` | `tenant_id` copiado do agente, para a policy |
| `number` | 1, 2, 3… Único por agente |
| `definition` | jsonb, a `AgentDefinition` inteira |
| `definition_hash` | SHA-256 do JSON canônico. Toda execução guarda o seu |
| `reach` | text[]: os nomes das ferramentas do alcance efetivo da árvore no momento da publicação, em ordem. É o retrato que a tela mostra; a comparação do gatilho é refeita a cada execução (A16) |
| `change_note` | Até 300 caracteres, opcional |
| `changed_fields` | text[]: quais campos mudaram em relação à versão anterior |
| `published_by`, `published_at` | |

### `agent_tenant_setting`

Uma linha por organização. Tenant, RLS. Único escritor: `settings-store.ts`. É o **teto** (A36).

| Coluna | Padrão | Observações |
|---|---|---|
| `enabled` | `false` | Só o owner liga, com o termo aceito; ligar pede `confirmIdentity` |
| `tool_sets` | `{basico}` | Conjuntos que qualquer agente da organização pode usar |
| `write_enabled` | `false` | Teto: criar e editar |
| `delete_enabled` | `false` | Teto: pedir exclusão |
| `personal_data_enabled` | `false` | Teto: ferramentas com dado pessoal de clientes vão ao provedor |
| `automation_enabled` | `false` | Teto: gatilhos sem pessoa. Exige a feature `agent_automation` |
| `auto_reply_enabled` | `false` | Teto: resposta automática. Exige a feature `agent_auto_reply` |
| `monthly_budget_micro_usd` | nulo | Teto mensal de gasto da organização com agentes; nulo: só os tetos da plataforma |
| `code_agents` | `{}` | jsonb por chave de agente em código: `{ enabled, autonomousTools, autoReplyAllowed }`. Ausente: ligado, sem autonomia e sem resposta automática |
| `terms_version`, `terms_accepted_by`, `terms_accepted_at` | | Termo dos agentes (modelo do Bizu, PA14) |
| `updated_at`, `updated_by` | | |

Todo interruptor passando a `true` exige `confirmIdentity`, com limite de 5 tentativas por
minuto por pessoa, como no chat. Baixar o teto vale no passo seguinte de qualquer execução em
curso e em qualquer decisão pendente (`spec-execucao.md`, "Releitura").

## Rascunho, publicação e versões

```text
criar -> draft --publicar--> published (v1) --editar rascunho--> published (v1, rascunho mudou)
                                   |                                   |
                                   +----------- publicar --------------+--> published (v2)
          arquivar <-> restaurar          excluir (sem gatilho armado)
```

- **Salvar o rascunho** (`PUT /api/agents/:id/draft`) grava o JSON inteiro, com a
  `draft_updated_at` lida pelo cliente no `WHERE`: duas pessoas editando, a segunda recebe 409
  `AGENT_DRAFT_CONFLICT` e não sobrescreve. Rascunho pode estar incompleto.
- **Publicar** valida tudo (abaixo), cria a versão `n + 1`, aponta `active_version_id` e grava
  `agent.published` na auditoria, na mesma transação. O rascunho continua igual à versão nova.
  Na mesma transação, todo gatilho armado cuja árvore contém este agente é conferido: alcance
  maior pausa sempre; mudança de definição pausa quando quem publica **não** é o responsável
  do gatilho, e atualiza o retrato quando é (A16 e A40, `spec-automacao.md`). A resposta traz
  os gatilhos que pausaram e os que foram atualizados.
- **Voltar a uma versão** copia a definição dela para o rascunho. Não reativa a versão antiga:
  volta a valer depois de publicada de novo, como versão nova. O histórico não tem buracos.
- **Arquivar** tira o agente das listas de uso, pausa os gatilhos dele (`paused_reason =
  agent_archived`) e recusa execução nova. Não apaga nada.
- **Excluir** exige o agente sem gatilho armado e sem ser sub-agente de outro publicado. Apaga
  versões, exemplos e casos (`CASCADE`). As execuções ficam, com `agent_id` nulo e o nome
  copiado, até a poda.
- **Duplicar** cria um agente novo em `draft` com a definição do rascunho.

### Validação

| Regra | Ao salvar | Ao publicar |
|---|---|---|
| Schema Zod, tamanhos | recusa | recusa |
| Texto com cara de credencial nas instruções | recusa | recusa |
| Modelo existe, é `chat` e está ligado | aviso | recusa |
| Toda ferramenta e todo conjunto existem no registro | aviso | recusa |
| Conjunto ou ferramenta fora do teto da organização | aviso ("não vai rodar com o teto atual") | aviso |
| Bases existem, são da organização e estão `ready` ou `reindexing` | aviso | recusa |
| Sub-agente existe, é da organização, está `published` e não é `external` | aviso | recusa |
| Ciclo de delegação (A9) | **recusa**, com o caminho (`A → B → A`) | recusa |
| Profundidade da árvore acima de `AGENT_MAX_DEPTH` | recusa | recusa |
| Regras de `audience = external` | recusa | recusa |
| `reply.allowedLinkHosts` e `reply.allowedContacts`: host em ASCII, sem esquema, caminho nem porta; contato no formato normalizado; até 20 de cada | recusa | recusa |
| `surfaces` com `trigger` e ferramenta `delete` na árvore | aviso ("sempre vai pedir aprovação de uma pessoa") | aviso |

O ciclo é conferido no grafo **como ele está no banco na hora**, em transação com
`pg_advisory_xact_lock` da organização: duas gravações simultâneas não fecham um ciclo entre si.
A execução confere de novo (`spec-execucao.md`).

### Alcance efetivo

`reach.ts` calcula, para uma versão, a união das ferramentas dela com as ferramentas **de
leitura** de toda a árvore de sub-agentes (nas versões ativas), com categoria e conjunto.
Escrita de sub-agente não entra: ele nunca grava (A39). A tela mostra antes de publicar e
antes de armar um gatilho: "este agente pode ler X, criar Y, editar Z, pedir a exclusão de W".
O gatilho guarda o alcance que a pessoa viu ao armar e o compara com o alcance atual antes de
cada execução (A16, `spec-automacao.md`).

## Modelos da plataforma (AG6)

- Linha de `agent` com `tenant_id` nulo, criada em `/admin/agentes` por `platform_owner`. Tem
  rascunho e versões como qualquer agente.
- Um modelo **não roda** em organização nenhuma. Ele só é copiado: `POST
  /api/agents/templates/:id/copy` cria um agente da organização em `draft`, com a definição da
  versão ativa do modelo, e guarda `template_agent_id` e `template_version`.
- A definição de um modelo não aceita `knowledgeBaseIds` nem `subagents` (os ids são da
  organização). A cópia os recebe depois.
- Versão nova do modelo não altera cópia nenhuma. A lista da organização mostra "há uma versão
  mais nova deste modelo", e a pessoa compara e decide.
- **Modelo não roda no `/admin`.** Não existe execução com `scope: "platform"`
  (`spec-execucao.md`), e a plataforma não tem cadastro de organização para ler. Para testar um
  modelo, o `platform_owner` o copia para uma organização de teste e usa o playground de lá.

## Agentes em código (AG6)

```ts
// src/lib/agents/catalog/resumo-do-cliente.ts
export default defineAgent({
  key: "resumo_do_cliente",                 // snake_case, único, estável
  name: "Resumo do cliente",
  description: "Resume o cadastro e as últimas conversas de um cliente",
  instructions: "…",
  toolSets: ["clientes", "atendimento"],
  tools: [],
  excludeTools: [],
  subagents: [],                             // chaves de outros agentes em código
  limits: { maxSteps: 6, budgetMicroUsd: null, timeoutS: 60 },
  surfaces: ["action"],
  subject: "customer",                       // o contexto que o ponto do produto entrega
  input: null,
});
```

- Descoberta por `import.meta.glob("./catalog/*.ts")`, como os módulos de provedor do projeto.
  `define-agent.ts` valida na subida: chave repetida, ferramenta inexistente ou ciclo derrubam a
  subida, com a mensagem do que está errado.
- **Sem id de modelo** (A22). O modelo é escolhido em `/admin/agentes`, guardado na chave
  `agents` de `platform_setting` (`{ enabled, codeAgents: { [key]: { modelRef, enabled } } }`). Sem
  escolha, vale o modelo padrão da organização.
- Aparece na lista da organização como **"do sistema"**: leitura, playground e uso; sem edição.
  O owner pode desligar um (`code_agents`) ou **copiar** para um agente da organização
  e editar a cópia.
- A definição não vai para o banco. A execução guarda `agent_key` e o `definition_hash`
  calculado do código. Versão é o deploy.
- Agente em código não tem `knowledgeBaseIds` (bases são da organização). Para usar base, o
  owner copia o agente.
- Sem pessoa, agente em código segue as mesmas regras: gatilho armado por alguém, autonomia
  liberada pelo owner. Isso fica fora da tabela `agent`: o gatilho guarda `agent_key` no lugar
  de `agent_id` (`CHECK`: exatamente um dos dois), e a liberação do owner fica em
  `agent_tenant_setting.code_agents`, um jsonb por chave (`{ enabled, autonomousTools,
  autoReplyAllowed }`). A definição continua vindo do código, e nada disso conta no limite
  `agents`.

### Caminho do desenvolvedor

Quatro maneiras de ligar um agente a um ponto do produto. Todas passam por `composeRun`.

| Quero | Uso | O que acontece |
|---|---|---|
| Um botão em uma tela | `<AgentAction agent="resumo_do_cliente" subject={{ type: "customer", id }} />` (`src/components/agents/agent-action.tsx`) | Chama `POST /api/agents/run` com a sessão da pessoa e mostra a resposta em streaming, com os cartões de confirmação |
| Rodar de dentro de uma rota minha | `runAgent({ agent: { key }, input, subject, user, tenantId })` (`src/lib/agents/run.ts`) | Roda em processo, com o principal da pessoa da requisição. Sem pessoa, recusa: `AGENT_PRINCIPAL_REQUIRED` |
| Rodar quando algo acontece | `defineAgentEvent({ key: "customer.created", label, subject: "customer" })` e, no ponto do produto, `emitAgentEvent(after, "customer.created", { tenantId, subjectId })` | O evento aparece na tela de gatilhos; se há gatilho armado, uma execução entra na fila (`spec-automacao.md`) |
| Rodar em horário | Nada em código | O owner arma um gatilho de agenda na tela |

Regras do caminho:

- `runAgent` **nunca** recebe um principal pronto nem um `tenantId` solto vindo do cliente:
  recebe o `user` e o `tenantId` que os guardas da rota já validaram. Não existe sobrecarga "em
  nome do sistema".
- `subject` é um par `{ type, id }` de uma lista fechada em código (`SUBJECTS`: `customer`,
  `conversation`; o projeto derivado acrescenta os dele). Ele entra na entrada do agente como um
  bloco marcado como dado ("Contexto da tela: cliente `<id>`"). O agente lê o registro pelas
  ferramentas, e a permissão é a da pessoa: passar o id de um registro que ela não vê não dá
  acesso a ele.
- `emitAgentEvent` só enfileira, depois do commit (o `AfterCommit` que os tratadores do projeto
  já recebem). Nunca roda modelo dentro da transação de negócio.
- A receita com o passo a passo entra em `docs/context/receitas.md`.

## Rotas do cadastro

Todas com `requireAuth`, `requireTenant`, contrato Zod em `src/lib/schemas/agent.ts`,
`sameOrigin` e `jsonBodyLimitOf`. Com `AGENTS_ENABLED` diferente de `true`, tudo é 404.
`blockWhileImpersonating` vale em toda mutação. Fora as rotas de configuração, exigem a feature
`agents` do plano e `agent_tenant_setting.enabled`. **Exceção (AG1, decisão do proprietário):** em `read_only`, ler o cadastro, arquivar e excluir um
agente não exigem a feature nem os agentes ligados, porque a assinatura encerrada já tirou a feature.

| Rota | Permissão | O que faz |
|---|---|---|
| `GET /api/agents` | `agent:read` | Lista: da organização e do sistema, com estado, versão ativa e superfícies |
| `GET /api/agents/options` | `agent:manage` | O que o editor oferece: conjuntos e ferramentas (com o que o teto barra), modelos, bases, agentes que podem ser sub-agentes, eventos |
| `POST /api/agents` | `agent:manage` | Cria em `draft`. Limite `agents` do plano, com trava contra corrida |
| `GET /api/agents/:id` | `agent:read` | Registro, rascunho e versão ativa. Sem `agent:manage`, sem o rascunho |
| `PATCH /api/agents/:id` | `agent:manage` | Nome, descrição, slug |
| `PUT /api/agents/:id/draft` | `agent:manage` | Salva o rascunho (com a conferência de conflito) |
| `GET /api/agents/:id/publish/preview` | `agent:manage` | O que a tela mostra antes de publicar: campos alterados, alcance efetivo, gatilhos que pausariam e por quê (A16, A40) e se o `definition_hash` já foi avaliado. Não grava nada |
| `POST /api/agents/:id/publish` | `agent:manage` | Publica; devolve a versão, os gatilhos que pausaram e os que tiveram o retrato atualizado (A16, A40) |
| `GET /api/agents/:id/versions`, `GET …/versions/:versionId` | `agent:read` | Lista e detalhe |
| `POST /api/agents/:id/versions/:versionId/restore` | `agent:manage` | Copia a versão para o rascunho |
| `POST /api/agents/:id/duplicate` | `agent:manage` | Limite `agents` |
| `POST /api/agents/:id/archive`, `…/restore` | `agent:manage` | Restaurar confere o limite `agents` |
| `DELETE /api/agents/:id` | `agent:manage` | Com as condições de "Excluir" |
| `GET /api/agents/:id/reach` | `agent:read` | Alcance efetivo do rascunho ou de uma versão |
| `PUT /api/agents/:id/autonomy` (AG7; em agente de código, `PUT /api/agents/code/:key/autonomy`) | `requireOwner` + `confirmIdentity` | `autonomous_tools` e `auto_reply_allowed`. Só nomes de ferramenta `write` que estão no alcance da versão ativa. Lista que cresce pausa os gatilhos armados por outra pessoa (A40); a resposta diz quais. Auditoria `agent.autonomy_updated` |
| `GET /api/agents/templates`, `POST /api/agents/templates/:id/copy` | `agent:manage` | Modelos da plataforma (AG6) |
| `GET /api/agents/settings` | `agent:read` | O teto, sem quem aceitou o termo para quem não é owner |
| `PUT /api/agents/settings` | `requireOwner`; `confirmIdentity` em tudo que **liga** ou alarga | Liga, desliga e muda o teto. Auditoria `agent.setting_updated` |
| `POST /api/agents/settings/disable` | `requireOwner` | Desliga tudo. Rota própria, aberta em `read_only` |
| `GET /api/agents/usage` | `agent:manage` | Execuções, tokens e custo por agente e por dia, contra os limites |

Plataforma, com `requirePlatform(["platform_owner"])` e 2FA conferido de forma explícita (a
mesma regra do chat do `/admin`):

| Rota | O que faz |
|---|---|
| `GET/POST /api/admin/agents`, `GET/PATCH/DELETE /api/admin/agents/:id`, `PUT …/draft`, `POST …/publish`, `GET …/versions*`, `POST …/versions/:versionId/restore` | Cadastro de modelos. Sem rota de execução |
| `GET/PUT /api/admin/agents/config` | Interruptor da plataforma (`agents.enabled`, ligado por padrão; é o freio de emergência, e onde ele age está em `spec-automacao.md`, "Interruptor da plataforma") e os ajustes dos agentes em código (modelo e ligado). Auditoria `agent.platform_switch` |
| `GET /api/admin/agents/usage` | Execuções e custo por organização, lido em `withPlatformScope` |

**Somente leitura (`read_only`):** entram em `OPEN_WHEN_READ_ONLY`, por método e caminho exatos:
`POST /api/agents/settings/disable`, parar uma execução, recusar uma confirmação ou uma
aprovação, pausar, desarmar e excluir um gatilho, arquivar e excluir um agente, excluir
documento e base de conhecimento, e devolver uma conversa à equipe. Organização inadimplente não roda agente, mas desliga
o que é dela.

### Permissões

Recursos novos em `statements` (`src/lib/auth/permissions.ts`):

| Permissão | Dá direito a | owner | admin | member |
|---|---|---|---|---|
| `agent:read` | Ver agentes, versões e as próprias execuções | sim | sim | sim |
| `agent:run` | Usar agente no chat e no botão de ação | sim | sim | sim |
| `agent:manage` | Criar, editar, publicar, playground, exemplos e avaliação; ver o **registro** das execuções da organização (quem, quando, ferramentas chamadas, desfecho, custo), **sem o conteúdo** (A41) | sim | sim | não |
| `agent:arm` | Armar gatilho em seu nome e decidir as pendências dele | sim | sim | não |

Papéis personalizados recebem qualquer uma. Teto, autonomia e resposta automática são
`requireOwner`, fora do RBAC, como a gestão do chat. O **conteúdo** das execuções de outra
pessoa também: só o owner o lê (A41), porque ele guarda resultados de ferramenta obtidos com
as permissões de quem rodou.

**`agent:manage` não é pequeno.** Quem o tem escreve o que os agentes fazem. Por isso ele não
basta para mudar o que roda em nome de outra pessoa (A40) nem para ler o que rodou com as
permissões dela (A41). A tela de papéis diz isso ao lado da permissão.

**O que a permissão não dá:** nenhuma delas alarga o que o agente faz. `agent:run` sem
`customer:update` usa um agente que edita cliente e vê a ferramenta de edição sumir (A6).

### Plano e limites

| Chave | Tipo | Conta |
|---|---|---|
| `agents` | feature | Sem ela, o módulo responde 403 `FEATURE_NOT_IN_PLAN` |
| `agent_automation` | feature | Gatilhos sem pessoa |
| `agent_auto_reply` | feature | Resposta automática |
| `agents` | limite | Agentes não arquivados da organização |
| `agent_runs_month` | limite | Execuções **raiz** de playground, ação, gatilho e avaliação no mês (UTC). Chat não conta aqui: consome `ai_messages_month`. Sub-agente não conta: é da árvore |
| `agent_triggers` | limite | Gatilhos armados |
| `agent_replies_month` | limite | Respostas automáticas enviadas no mês. É limite próprio, além de `agent_runs_month` (PA17) |

- **Limite ausente vale 0** (A35). A leitura é de `usage-store.ts`, não de `evaluateLimit`, e
  `/api/me` publica o valor já resolvido.
- `agent_runs_month` e `agent_replies_month` usam a mesma reivindicação atômica do chat
  (`INSERT … ON CONFLICT DO UPDATE … WHERE usado < limite`), em uma tabela `agent_usage_month`
  (`tenant_id`, `period`, `runs`, `replies`), tenant, RLS.
- Só com a chave da plataforma. Com chave própria da organização (chat, AC7), a execução não
  consome `agent_runs_month` nem os tetos de custo, como no chat. `agent_replies_month` vale
  sempre: é limite de produto, não de custo.
- `hasFeature` nasce no MCP (M1a) ou no chat (AC1); aqui só é usado.

## Auditoria

Ações novas na união `AuditAction`, com `via` e `via_id` quando vêm de execução. Metadados só
com ids e enums, como o projeto exige: `agent.created`, `agent.published`, `agent.archived`,
`agent.restored`, `agent.deleted`, `agent.template_copied`, `agent.setting_updated`,
`agent.autonomy_updated`, `agent.trigger_armed`, `agent.trigger_paused`,
`agent.trigger_disarmed`, `agent.decision_confirmed`, `agent.decision_refused`,
`agent.reply_enabled`, `agent.reply_disabled`, `agent.examples_exported`,
`agent.platform_switch`.

Salvar rascunho não é auditado (é edição em curso); publicar é. O que o agente **faz** é
auditado pela rota que a ferramenta chama, com `via = agent` e `via_id` da execução, e a tela
de auditoria mostra "via agente `<nome>`, em nome de `<pessoa>`". Em modo `chat` a origem é a
do chat (`via = assistant`, `via_id` da conversa), e o agente é achado pelo `run_id` de
`tool_call`.
