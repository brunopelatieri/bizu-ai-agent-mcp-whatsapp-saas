# SPEC: camada de modelo, chaves, uso e custo

- **Parte de:** `docs/specs/assistant-chat/spec.md`
- **Pasta:** `src/lib/ai/`. Serve o chat hoje e os agentes do item 3 depois.
- **Origem do desenho:** registro de módulos do Bizu (`src/lib/payments/registry.ts`,
  `src/lib/channels/registry.ts`); cifra de credenciais (`src/lib/crypto/secrets.ts`,
  `src/lib/tenant/credentials.ts`); limites e lições do ZAP CRM BR (assistente da plataforma);
  API do AI SDK 7, lida no repositório e ainda não executada (itens **(AC0)**).

## Arquivos de `src/lib/ai/`

| Arquivo | Faz |
|---|---|
| `types.ts` | `AiProviderModule`, `ModelRef`, `ResolvedModel`, `AiErrorCode`, `UsageRecord` |
| `registry.ts` | Descobre `./providers/*/index.ts` e registra os ids de `AI_PROVIDERS` |
| `providers/<id>/index.ts` | Um provedor: cria a instância do modelo, opções do pedido, tradução de erro, teste de chave |
| `catalog.ts` | Único leitor e escritor de `ai_model`; cache em processo de 30 s |
| `keys.ts` | Único leitor e escritor de `ai_provider_key`; única função que devolve uma chave em claro |
| `resolve.ts` | `resolveModel`: da referência pedida ao modelo, provedor e chave que vão rodar |
| `run.ts` | `streamModel` e `generateModel`: o único caminho até um provedor |
| `errors.ts` | Tabela única de erros do provedor para códigos estáveis |
| `usage.ts`, `usage-store.ts` | Cálculo de custo e o único escritor de `ai_usage` e `ai_usage_month` |
| `budget.ts` | Vaga do mês, teto diário e fatia por organização |
| `tool-adapter.ts` | `toAiSdkTools`: do `DefinedTool` do núcleo de ferramentas para a ferramenta do AI SDK |
| `testing.ts` | Provedor de mentira (`MockLanguageModel` do AI SDK) para os testes |

Regras de import, provadas por teste de arquitetura: só `src/lib/ai/` importa `ai` e
`@ai-sdk/*` no servidor; só `providers/<id>/` importa o pacote daquele provedor; `keys.ts` é o
único que chama `decryptSecret` com `aad` de IA; ninguém fora de `run.ts` chama `streamText` ou
`generateText`.

## Provedores

Cinco módulos, decididos pelo proprietário: OpenRouter (padrão), Anthropic, OpenAI, xAI e Google.

| Id | Pacote | Variável da chave | Papel |
|---|---|---|---|
| `openrouter` | `@openrouter/ai-sdk-provider` (da comunidade) | `AI_OPENROUTER_API_KEY` | Padrão: um contrato para modelos de vários fornecedores |
| `anthropic` | `@ai-sdk/anthropic` | `AI_ANTHROPIC_API_KEY` | Direto: cache de prompt explícito, raciocínio, PDF |
| `openai` | `@ai-sdk/openai` | `AI_OPENAI_API_KEY` | Direto: raciocínio, imagem e PDF |
| `xai` | `@ai-sdk/xai` | `AI_XAI_API_KEY` | Direto |
| `google` | `@ai-sdk/google` | `AI_GOOGLE_API_KEY` | Direto: imagem e PDF |

Versões conferidas no npm em 2026-12-24 e exigências de versão casada: `spec-referencias.md`.

```ts
export type AiProviderModule = {
  id: string;                       // minúsculas, o mesmo nome da pasta
  label: string;                    // "OpenRouter"
  /** Nome da variável da chave da plataforma. O módulo não lê o ambiente: quem lê é `keys.ts`. */
  envKey: string;
  /** Instância do AI SDK com a chave explícita e o endereço fixo do provedor (C5, C7). */
  createModel(input: { apiKey: string; modelId: string }): LanguageModel;
  /** `providerOptions` por pedido: cache, raciocínio, privacidade, roteamento. */
  requestOptions(input: { model: ModelRow; hasTools: boolean; tenantTag: string | null }): ProviderOptions;
  /** Erro do provedor para código estável. Nunca devolve o corpo do erro. */
  classifyError(error: unknown): AiErrorCode;
  /** Chamada barata e sem custo (listar modelos), para testar a chave ao salvar. */
  validateKey(apiKey: string): Promise<"ok" | "invalid" | "unavailable">;
  /** Custo real informado pelo provedor, em milionésimos de dólar, quando existir. */
  readCost?(providerMetadata: unknown): bigint | null;
  /** Reservado ao item 3; ausente nesta spec. */
  createEmbeddingModel?: never;
};
```

O que cada módulo cuida, e o que ainda é leitura sem prova:

- **`openrouter`:** `requestOptions` pede que o roteamento só use fornecedor que não guarda nem
  treina com os dados (`data_collection: "deny"`) e, havendo ferramentas, só fornecedor que as
  suporta (`require_parameters`). **(AC0)**: como o pacote da comunidade recebe essas opções e se
  devolve o custo em `providerMetadata`; a busca feita no repositório do AI SDK não achou nenhuma
  das três coisas. `tenantTag` é um hash do id da organização, sem dado pessoal, para o painel do
  provedor separar o uso. O corpo de erro do OpenRouter traz identificador de usuário e **nunca**
  vai a log (lição do ZAP).
- **`anthropic`:** cache de prompt por marcação no bloco de instruções e na lista de ferramentas;
  raciocínio por orçamento quando o modelo tem a capacidade.
- **`openai`, `xai`, `google`:** cache automático do provedor; raciocínio por nível de esforço
  onde existir.
- **Todos:** nenhuma ferramenta executada pelo provedor é registrada (C9). Um teste varre os
  módulos e falha se algum importar `webSearch`, `codeExecution`, `urlContext` e parecidos.

Provedor novo em projeto derivado: uma pasta com `index.ts`, o id em `AI_PROVIDERS`, a variável da
chave em `env.ts` e `.env.example`, e modelos no catálogo. Nada de chat, rota ou tela.

## Catálogo de modelos

Tabela de plataforma `ai_model`, editada em `/admin/ia` (PC7). Não há lista de modelos no código.

| Coluna | Tipo | Observações |
|---|---|---|
| `id` | uuid | |
| `provider` | text | Id de um módulo. Modelo de provedor não registrado fica na lista, marcado como indisponível |
| `model_id` | text | O id do modelo **no provedor**, como texto (no OpenRouter, `fornecedor/modelo`). Único com `provider` |
| `label` | text | Nome mostrado à pessoa |
| `kind` | text | `CHECK` com `chat`. `embedding` entra no item 3 |
| `enabled` | boolean | Desligar tira o modelo da escolha na hora; conversa presa a ele volta ao padrão |
| `is_default` | boolean | Único parcial: um só padrão da plataforma |
| `capabilities` | json | Lista fechada: `tools`, `image`, `pdf`, `reasoning`, `prompt_cache` |
| `context_tokens`, `max_output_tokens` | integer | Informados por quem cadastra; usados para cortar o histórico e o teto de saída |
| `input_usd_per_mtok`, `output_usd_per_mtok`, `cache_read_usd_per_mtok`, `cache_write_usd_per_mtok` | numeric(12,6), nulos | Preço por milhão de tokens. **Sem preço de entrada e de saída, o modelo não roda com a chave da plataforma** (custo sem medida é falha fechada) |
| `fallback_model_id` | uuid, nulo | Modelo reserva (C8). Não pode apontar para si nem formar ciclo |
| `portal_allowed` | boolean | Se o owner pode escolhê-lo para o chat do portal |
| `created_at`, `updated_at` | timestamp | |

- Sem `tools` em `capabilities`, o turno roda **sem ferramentas** e a interface avisa.
- Cadastro pede confirmação de identidade (`confirmIdentity`) e gera auditoria da plataforma
  (`ai.model_created`, `ai.model_updated`, `ai.model_deleted`).
- Nenhum nome de modelo aparece nesta spec. Os exemplos do guia e de `AI_SEED_MODEL` são
  conferidos na AC0, com a data (QC2).

### Qual modelo roda

`resolveModel({ scope, tenantId, threadModel, surface })`, nesta ordem, parando no primeiro válido
(existe, `enabled`, provedor registrado, e `portal_allowed` quando `surface` é o portal):

1. O modelo da conversa (a pessoa trocou), se a organização permite a troca.
2. O padrão da organização (`ai_tenant_setting.default_model_id`); no portal,
   `portal_model_id`.
3. O padrão da plataforma (`is_default`).

Nada válido: `AI_NO_MODEL`. A resposta diz qual modelo rodou, e ele fica gravado na mensagem.

## Chaves

### Da plataforma

Variável de ambiente por provedor (tabela acima). Lida uma vez por `keys.ts`. Nunca vai a log, a
resposta de API nem ao navegador: `/admin/ia` mostra só "configurada" ou "ausente".

### Da organização (chave própria, PC2)

Tabela `ai_provider_key`, de tenant, com `enableRLS()` e `tenantPolicy()`:

| Coluna | Observações |
|---|---|
| `id`, `tenant_id`, `provider` | Único em (`tenant_id`, `provider`) |
| `encrypted_secret`, `key_version` | `encryptSecret` de `src/lib/crypto/secrets.ts` (AES-256-GCM), com `aad = ai:<tenantId>:<provider>` |
| `last4` | Os quatro últimos caracteres, para a tela (`maskSecret`) |
| `status` | `active`, `invalid` |
| `validated_at`, `invalid_at`, `created_by`, `created_at`, `updated_at` | |

- Só o owner cadastra (`ai_chat:manage`), com `confirmIdentity`. A chave é testada ao salvar
  (`validateKey`); inválida não é gravada. Depois de salva, **nunca mais é devolvida**: a tela
  mostra o provedor, os quatro últimos caracteres e a situação.
- `rotateCredentials()` (`src/lib/tenant/credentials.ts`) passa a recifrar esta tabela também.
- O provedor respondeu 401 ou 403 com a chave da organização: `status` vira `invalid`, o owner
  recebe um aviso na tela de configuração, e os turnos seguintes falham com `AI_KEY_INVALID` até
  ele trocar ou remover a chave.
- Auditoria: `ai.key_saved`, `ai.key_removed`, `ai.key_invalidated` (só o provedor, nunca a chave).
- Excluir a organização apaga as chaves. A exportação da LGPD não traz chave.

### Ordem (C6)

```text
chave da organização para o provedor do modelo
  ├─ existe e está `active`  -> usa (origem `tenant`; não consome cota nem teto diário)
  ├─ existe e está `invalid` -> AI_KEY_INVALID      (nunca cai para a da plataforma)
  └─ não existe
        chave da plataforma (variável de ambiente)
          ├─ existe -> usa (origem `platform`; consome cota do plano e teto diário)
          └─ ausente -> AI_NO_KEY
```

O chat do `/admin` usa sempre a chave da plataforma. O chat do portal segue a mesma ordem da
organização.

## `streamModel`: o único caminho até o provedor

```ts
export function streamModel(input: {
  purpose: "chat";                       // o item 3 amplia a lista
  surface: "app" | "admin" | "portal";
  actor: { userId: string } | { portalUserId: string; customerId: string };
  tenantId: string | null;
  resolved: ResolvedModel;               // de `resolveModel`
  instructions: string;
  messages: ModelMessage[];
  tools?: ToolSet;                       // de `toAiSdkTools`
  stopWhen?: StopCondition[];
  abortSignal: AbortSignal;
  onStepEnd?(step: StepInfo): Promise<void>;
}): ModelStream;
```

O que ele faz, e quem chama não precisa repetir:

1. Cria a instância (`createModel`) e junta `requestOptions`.
2. Chama `streamText` com `instructions` (o campo `system` está obsoleto no AI SDK 7),
   `maxOutputTokens`, tempo limite e `stopWhen`. **O padrão do AI SDK é parar no primeiro passo**:
   sem `stopWhen` o modelo chama a ferramenta e não responde. O chat passa
   `isStepCount(AI_MAX_STEPS)` e as paradas de confirmação (`spec-conversa.md`).
3. **Falha antes do primeiro pedaço** (C8): se o erro é de indisponibilidade, tenta mais uma vez
   o mesmo modelo; persistindo, troca para `fallback_model_id` (com a chave resolvida de novo
   para o provedor dele) e tenta uma vez. Depois do primeiro pedaço, nenhum reenvio.
4. Traduz o erro por `classifyError` e `errors.ts`. O texto do provedor não segue adiante.
5. No fim, **em qualquer desfecho**, entrega um `UsageRecord` a `usage-store.ts`. Falha ao gravar
   vai para `logError` e não muda a resposta (C12).

### Erros estáveis

| Situação | Código | HTTP antes do stream | O que a pessoa lê |
|---|---|---|---|
| Módulo desligado | – | 404 | – |
| Organização sem a feature ou com o chat desligado | `AI_DISABLED` | 403 | "O assistente não está ligado nesta organização" |
| Sem modelo válido | `AI_NO_MODEL` | 503 | "A IA ainda não foi configurada" |
| Sem chave | `AI_NO_KEY` | 503 | "A IA ainda não foi configurada" |
| Chave da organização recusada (401, 403) | `AI_KEY_INVALID` | 502 | "A chave de IA da organização foi recusada. Avise o responsável" |
| Sem crédito no provedor (402) | `AI_NO_CREDIT` | 502 | "O provedor de IA está sem crédito" |
| Limite do plano | `PLAN_LIMIT_REACHED` (o código que o Bizu já usa) | 403 | "As mensagens do mês acabaram", com o caminho |
| Teto diário ou fatia da organização | `AI_BUDGET_REACHED` | 429 | "O assistente volta amanhã" |
| Mensagens por minuto ou turnos simultâneos | `AI_RATE_LIMITED` | 429 | "Espere um instante" |
| Provedor fora, depois das tentativas | `AI_PROVIDER_UNAVAILABLE` | 502 | "A IA está indisponível agora. Tente de novo" |
| Conversa maior que o modelo aceita | `AI_CONTEXT_TOO_LONG` | 413 | "Esta conversa ficou longa demais. Comece outra" |
| Filtro de conteúdo do provedor | `AI_REFUSED` | – (dentro do stream) | "O modelo não respondeu a esse pedido" |
| Qualquer outro | `AI_ERROR` | 500 | "Algo deu errado" |

Erro depois que o stream começou chega como parte de erro do protocolo, com o mesmo código, e a
mensagem fica gravada com `status = error`.

## Medição de uso

### `ai_usage`

Uma linha por turno, **sem conteúdo**. `scopedPolicy` (tenant ou plataforma, como `file`).

| Coluna | Observações |
|---|---|
| `id`, `created_at` | |
| `tenant_id` | Nulo no chat do `/admin` |
| `user_id`, `portal_user_id`, `customer_id` | No máximo um ator (`CHECK`: equipe ou portal, nunca os dois). `ON DELETE SET NULL`: excluída a pessoa, a linha fica como contagem |
| `purpose` | `chat` |
| `surface` | `app`, `admin`, `portal` |
| `thread_id` | Sem FK: a conversa pode ser apagada e a linha fica |
| `kind` | `message` (consome a cota) ou `continue` (continuação depois de um clique) |
| `provider`, `model_id` | Texto, como rodou (o reserva, se houve troca) |
| `key_origin` | `platform` ou `tenant` |
| `input_tokens`, `cache_read_tokens`, `cache_write_tokens`, `output_tokens`, `reasoning_tokens` | Do `usage` do AI SDK (`inputTokenDetails`, `outputTokenDetails`) |
| `cost_micro_usd` | Milionésimos de dólar (bigint). Nulo quando a chave é da organização e o modelo não tem preço |
| `cost_source` | `provider` (informado) ou `estimated` (tokens × preço do catálogo naquele momento) |
| `steps`, `tool_calls` | Contagens |
| `outcome` | `ok`, `stopped`, `error`, `timeout` |
| `error_code` | Um dos códigos estáveis, nulo em `ok` |
| `duration_ms`, `first_token_ms` | A métrica dos 3 segundos do PRD sai daqui |

Índices: (`tenant_id`, `created_at`), (`created_at`) e (`customer_id`, `created_at`). Poda por
`AI_USAGE_RETENTION_DAYS` no `maintenance.prune`.

Custo estimado: `input × preço_entrada + cache_read × preço_cache_leitura + cache_write ×
preço_cache_escrita + output × preço_saída` (o raciocínio é cobrado como saída), em aritmética de
inteiros sobre milionésimos de dólar. O preço usado é o do catálogo na hora; mudar o preço não
recalcula o passado.

### `ai_usage_month`: a cota do plano

Tabela de tenant (RLS): `tenant_id`, `period` (`AAAA-MM`, mês civil em UTC), `messages`,
`updated_at`; chave primária (`tenant_id`, `period`). Único escritor: `usage-store.ts`.

`claimMessage(tenantId)` roda **antes** de qualquer chamada ao provedor, em uma instrução:

```sql
INSERT INTO ai_usage_month (tenant_id, period, messages) VALUES ($1, $2, 1)
ON CONFLICT (tenant_id, period) DO UPDATE SET messages = ai_usage_month.messages + 1
WHERE ai_usage_month.messages < $limite
RETURNING messages;      -- nenhuma linha: limite atingido
```

- Limite ausente no plano vale **zero** (falha fechada; no ZAP a ausência também é zero).
- `kind = continue` não reivindica vaga: é a mesma mensagem.
- Turno que falhou **antes do primeiro pedaço** devolve a vaga (`messages - 1`). Falha depois
  disso conta: houve custo.
- Chave da organização: não reivindica e não confere o limite (C10).
- `/api/me` passa a trazer `limits.ai_messages_month` e o uso do mês, como os outros limites.

## Plano e limites

| Item | Valor | Onde |
|---|---|---|
| Feature | `ai_chat` | `plan.features`; conferida por `hasFeature` (criada pela spec do MCP, fase M1a; se o chat vier antes, nasce aqui, igual) |
| Limite | `ai_messages_month` | `plan.limits`. Seed de exemplo: 100, 1.000 e 5.000 (QC3). Sem plano ilimitado na chave da plataforma. `0` com a feature ligada significa "só com chave própria" |
| Teto diário da plataforma | `AI_DAILY_BUDGET_USD` | `budget.ts`: soma de `cost_micro_usd` de hoje com `key_origin = platform`, com cache de 15 s. Atingido: `AI_BUDGET_REACHED` para toda chave da plataforma, inclusive o `/admin` |
| Fatia por organização | `AI_TENANT_DAILY_SHARE_PCT` | A mesma soma, filtrada pelo tenant |
| Mensagens por minuto | `AI_RATE_PER_MIN` | `rateLimit` do Bizu, chave por pessoa (não por IP) |
| Turnos simultâneos | 2 por pessoa | Contagem de `ai_thread.active_turn_id` da pessoa |
| Portal | Teto mensal e limite diário por cliente, definidos pelo owner | `ai_tenant_setting` (`spec-conversa.md`); o portal consome a mesma cota da organização, dentro desse teto |

Ordem das travas em um turno, da mais barata à mais cara: módulo ligado; feature do plano;
organização ligada e não suspensa; `read_only` (a guarda de mutação que já existe recusa o `POST`);
permissão; aviso aceito; mensagens por minuto; turnos simultâneos; modelo e chave; teto diário e
fatia (só com chave da plataforma); vaga do mês (só com chave da plataforma). A vaga é a última
porque é a única que escreve.

Limites conhecidos, registrados para não surpreender:

- O teto diário é conferido **antes** do turno e somado **depois**. Turnos simultâneos podem
  passar do teto em até (turnos em curso × custo máximo de um turno). É rede de segurança, não
  contador exato.
- O custo estimado depende do preço que a pessoa digitou no catálogo. Preço errado, custo errado.
- A soma do dia roda em escopo de plataforma (`withPlatformData`), em função única de `budget.ts`.

## Capacidades e serviços específicos (PC4)

| Capacidade | Como entra | Fase |
|---|---|---|
| Falar direto com o provedor | Um modelo do catálogo com `provider` diferente de `openrouter` | AC1 |
| Cache de prompt | `requestOptions`, quando o modelo tem `prompt_cache`. Instruções e ferramentas em ordem estável, para o prefixo não mudar entre turnos | AC1 (instruções), AC3 (ferramentas) |
| Raciocínio | `requestOptions`, quando o modelo tem `reasoning`. O texto do raciocínio não é guardado nem exibido (C28). **(AC0)**: a continuação depois de um clique de confirmação com raciocínio ligado, por provedor; se o provedor exigir o bloco de raciocínio de volta, a continuação roda com o raciocínio desligado | AC1 |
| Imagem e PDF anexados | Parte `file` na mensagem, só quando o modelo tem `image` ou `pdf` | AC9 |
| Busca na web, execução de código, leitura de URL | **Nunca** (C9) | – |
| Embeddings, fine-tuning, batch, upload de arquivo ao provedor | Item 3, pelo módulo do provedor direto | – |

## Rotas de gestão da camada de modelo

Todas com `requireAuth` e contrato Zod em `src/lib/schemas/ai.ts`. Detalhe das telas em
`spec-interface.md`.

| Rota | Guarda | Faz |
|---|---|---|
| `GET /api/admin/ai/providers` | `requirePlatform(["platform_owner"])` | Provedores registrados e se há chave (sim ou não) |
| `GET /api/admin/ai/models` | idem | Catálogo inteiro |
| `POST /api/admin/ai/models`, `PATCH …/:id`, `DELETE …/:id` | idem, `sameOrigin`, `blockWhileImpersonating`, `confirmIdentity` | Mantém o catálogo |
| `GET /api/admin/ai/usage` | `requirePlatform(["platform_owner", "platform_support"])` | Mensagens, tokens e custo por organização e por dia; gasto de hoje contra o teto |
| `GET /api/ai/keys` | `requireTenant`, `requirePermission("ai_chat:manage")` | Provedores com chave própria: `last4` e situação |
| `PUT /api/ai/keys/:provider` | idem, `sameOrigin`, `blockWhileImpersonating`, `confirmIdentity`, limite de 5 por minuto | Testa e grava a chave |
| `DELETE /api/ai/keys/:provider` | idem | Remove |
| `GET /api/ai/usage` | `requirePermission("ai_chat:manage")` | Uso do mês da organização: mensagens, limite, e mensagens por pessoa (contagem, sem conteúdo) |

`:provider` é validado contra os ids registrados; fora da lista, 404.
