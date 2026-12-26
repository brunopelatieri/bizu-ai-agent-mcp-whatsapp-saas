# Núcleo de ferramentas

- **Escopo:** Como uma ferramenta de assistente é definida, escolhida, executada e registrada. Serve ao MCP, ao chat e aos agentes
- **Specs relacionadas:** `docs/specs/mcp/spec-ferramentas.md` (contrato), `spec-seguranca.md`; `docs/specs/assistant-chat/spec.md` e `docs/specs/agentes/spec.md` ("Impacto no MCP")
- **Paths do código:** `src/lib/tools/`, `src/db/schema/tools.ts`, `src/lib/lgpd/tool-data.ts`

## Estado atual (fases M2 a M7)

Pronto: definição, invariantes, seleção, execução, despachante, erros, `tool_call` e as consultas de sete conjuntos:
`basico` (seis), `clientes` (duas), `atendimento` (quatro), `organizacao` (quatro), `conhecimento` (duas, KB2), `plataforma` (seis) e `portal` (duas, AC8);
mais a escrita, com confirmação por código: `clientes` (quatro) e `atendimento` (sete); e o pedido de exclusão, em `clientes` (três). É do **núcleo**: não lê variável de módulo nem importa `src/lib/mcp/`, e segue de pé com ele apagado.
Usam-no o `/api/mcp` e o chat da equipe (`34-assistente-chat.md`, "Ferramentas"), cada lado com as do próprio escopo: `tenant`, `platform` (`/admin`) ou `portal`.

No chat, a escrita sai só pelo clique da pessoa ("Confirmação por clique"). Ainda fechado de propósito: o pedido de exclusão no chat (AC5) e toda
escrita dos agentes, que não aparece na lista e, chamada mesmo assim, termina em `erro_interno` sem gravar (AG3).

| Arquivo | Papel |
|---|---|
| `ceiling.ts` | O teto de áreas de uma organização, igual em toda origem: módulo desligado, área ligada, interruptor de dado pessoal |
| `sets.ts` | Listas fechadas (conjuntos, categorias, origens, desfechos). Módulo folha: os `CHECK` saem daqui |
| `define-tool.ts` | `defineTool` e `buildCatalog`. Invariante quebrada impede o processo de subir |
| `routes.ts` | Lista negra, `DELETE` nominais e o que portal e plataforma leem |
| `fields.ts`, `portable-schema.ts` | Campos prontos e o JSON Schema que todo provedor aceita |
| `registry.ts` | `selectTools` (o que aparece) e `runTool` (a execução) |
| `dispatcher.ts` | O único que chama `runAs`: leva o pedido à API, em processo |
| `outcome.ts`, `errors.ts` | O que o modelo lê |
| `call-store.ts` | O único que insere em `tool_call` |
| `confirmation.ts`, `confirmation-store.ts` | O portão da confirmação (por código no MCP, por clique no chat) e o único escritor de `tool_confirmation` |
| `approval.ts`, `approval-store.ts` | O pedido de exclusão, a decisão da pessoa e o único escritor de `tool_approval` |
| `as-person.ts` | Repete a sessão da pessoa que clicou numa chamada em processo. Nunca o `Authorization` |
| `testing.ts` | `runForTest`: roda uma ferramenta com a API respondida à mão |
| `catalog/` | As ferramentas, um arquivo por conjunto |

## O caminho de uma chamada

`runTool(tool, args, { principal, access, budget })` nunca lança e devolve o desfecho já limpo:

1. **Entrada.** `null` vale ausente e caractere invisível sai antes. Inválida: `entrada_invalida` com o campo e a dica,
   sem gastar limite e sem linha em `tool_call`.
2. **Limite.** O da origem (`budget`, do adaptador), o de escritas (`writeBudget`, em tudo que não é consulta) e o `hourlyLimit` da ferramenta.
3. **Acesso, de novo.** Conjunto, trava, permissão, `only` e `audience`: chamar pelo nome o que não foi listado é recusa.
4. **Simulação.** Com `principal.dryRun`, escrita responde `simulado` e não chama nada.
5. **Execução.** `ctx.call("rota", { params, query, body })` só alcança rota declarada e passa por **toda** a cadeia da
   API (`requireAuth`, tenant, permissão, plano, `read_only`). A permissão da ferramenta só decide se ela aparece.
6. **Registro.** Escrita em que nenhuma rota auditou grava `tool.write_executed`; toda chamada grava uma linha em `tool_call`.

O despachante monta o pedido do zero (nenhum cabeçalho de fora; escrita leva sempre o tipo JSON, mesmo sem corpo, senão o
`csrfGuard` a toma por formulário), confere o tipo de cada `:param`, espera 50 s e lê até
2 MB. Escrita que passa do prazo conta como feita na auditoria, porque a rota pode ter terminado.

**Cuidado com `runAs`:** o que nasce lá dentro herda o principal (`AsyncLocalStorage`). O despachante aquece antes os
módulos que carrega sob demanda; singleton novo com temporizador ou conexão (fila, pool) precisa do mesmo.

## Confirmação por código

Escrita que troca ou tira algo declara `confirmation: "token"` e chama `ctx.requireConfirmation(args, resumo, { state })` antes da rota de
escrita. Quem só acrescenta (`additive`, ou criar) não pede.

1. Sem `confirmacao`: nada é gravado. Volta `confirmacao_pendente` com o resumo (valor de antes e de depois), o código e `vence_em`.
2. Com ela, o código é consumido em uma sentença só (`UPDATE … WHERE`), e a escrita sai. Não valeu: `confirmacao_invalida`, sem dizer por quê.

- O código vale para a mesma conexão, pessoa, organização, ferramenta, argumentos e **estado** lido. O estado leva o que o resumo mostra: se
  alguém mudou na tela, a pessoa confirma de novo.
- `args` é o objeto inteiro da chamada; um recorte é erro de programação, e nada sai.
- Dura `TOOL_CONFIRMATION_TTL_MIN` (5). A tabela guarda só hashes: nem o código, nem os argumentos, nem o resumo.
- Situação: `pending`, `executing`, `executed` ou `failed`. Escrita que passou do prazo fica em `executing`: ninguém sabe se gravou.
- Texto de gente no resumo sai por `quoted()`, sempre entre aspas; o que não coube diz o tamanho. O valor **novo** sai inteiro, em
  partes se for longo (`fullText()`): ninguém confirma o que não leu.
- **O que não garante:** o modelo pode encadear as duas chamadas sem mostrar nada. Por isso exclusão e ação de saída ficam fora dela.
- **Homônimos:** o resumo identifica cliente e conversa pelo nome, sem telefone. O código está preso ao id certo, mas a pessoa não distingue
  dois "João". O nome do contato pode ser o do perfil do WhatsApp, que ele mesmo escolhe.
- O estado é conferido na segunda chamada, não na transação da rota: mudança na tela nesse instante pode ser sobrescrita.
- Fora do MCP o código não existe: `confirmacao` nos argumentos é sempre `confirmacao_invalida`.

### Confirmação por clique (chat)

Com `via: "assistant"`, **toda** `category: "write"` abre um pedido, também as cinco que no MCP gravam direto. É a mesma linha de
`tool_confirmation`, com o hash de um segredo descartado: nenhum código a consome.

- **Abrir:** volta `confirmacao_pendente` com `resumo` e `confirmacao_id`, sem código. Quem chama `requireConfirmation` usa o próprio resumo;
  a de `confirmation: "none"` declara `preview: { routes, describe }`, com rotas só `GET`, à parte das de `execute`. Sem `preview`,
  o cartão mostra o título e os argumentos crus. Resumo acima de `CARD_MAX_BYTES` (6 KB) é `entrada_invalida`: ninguém confirma o que não leu.
- **Clicar:** `confirmByClick({ confirmationId, tool, args, env })` é o único consumo. Só serve a `assistant`, escopo `tenant` e escrita.
  Passa a linha a `executing` antes de rodar qualquer coisa, casando id, pessoa, organização, conversa e ferramenta; depois o portão compara o
  hash dos argumentos e do estado lido. Na de `confirmation: "none"`, o estado é o próprio resumo do `preview`, montado de novo. Não bateu: `failed` / `confirmacao_invalida`, e o pedido está gasto.
- **Desfecho** (`ConfirmationEnd`): `executed`, `failed`, `refused`, `expired` ou `unknown`. `unknown` é a linha em `executing`: a escrita
  saiu e não se sabe se gravou (prazo, queda, resposta 5xx). Nunca é repetida.
- **Encerrar sem fazer:** `closeConfirmationIn(tx, …)`, na transação de quem chama. Se a linha já terminou, devolve como terminou.
- **Um por vez:** o adaptador do AI SDK põe as escritas de um passo em fila; aberto um pedido, as outras voltam `aguardando_decisao` e o laço para.
- **Limites conhecidos:** `favoritar_mensagem` mostra só o id, porque não há rota que leia uma mensagem; `aplicar_etiqueta_no_cliente` sem
  `customer:read` é recusada no chat (o cartão precisa do nome), e no MCP segue valendo.

Prova: `confirmation.test.ts`, `catalog/escrita.test.ts` e `tests/db/ai-chat-decisions.test.ts`.

`tool_confirmation` é apagada ao revogar a conexão, na exclusão da pessoa ou da organização e na poda, um dia depois de vencer.

## Pedido de exclusão

Excluir (`category: "delete"`, `confirmation: "human"`) é pedir. O modelo só alcança o `GET` do alvo; o `DELETE` fica em `approval.route`, que
`ctx.call` não conhece, e só roda no clique da pessoa.

```ts
approval: {
  action: "Excluir o cliente",
  route: { method: "DELETE", path: "/api/customers/:id", params: { id: "uuid" } },
  target: { type: "customer", route: "cliente", read: (data, id) => ({ label, details, impact, state, body }) },
},
execute: (ctx, args) => ctx.requestApproval(args.cliente_id),
```

`target.read` é a única leitura do alvo: serve ao resumo do assistente, à lista da tela e à conferência no clique. `null` é "não existe".

`details` vai **só à tela**, nunca ao assistente: no cliente, telefone e data de cadastro. O nome não basta, porque o próprio assistente pode
trocá-lo (`atualizar_cliente`) e pedir a exclusão em seguida. Alvo que alguma ferramenta renomeia precisa de `details` que nenhuma muda.

1. **Pedir** (`requestApproval`): lê o alvo e abre a linha `pending`, com o hash do estado. Volta `aprovacao_pendente` com o resumo e onde
   aprovar, **sem** o id do pedido. Repetir reencontra o mesmo pedido; se o registro mudou, o novo toma o lugar.
2. **Decidir** (`decideApproval`): lê de novo **com a sessão de quem clicou**, compara o hash, consome a linha em uma sentença só, audita
   `tool.approval_decided` e chama o `DELETE`, com a mesma sessão. A rota confere permissão, plano e `read_only` como na tela.
3. **Contar ao assistente:** ele chama de novo. Excluído é `ok`; recusado ou vencido, `aprovacao_recusada`.

- Lança se houver principal no contexto (`onlyThePerson`): nenhuma ferramenta decide, nem por dentro.
- Só a pessoa da conexão, na organização dela. Nem o owner decide pelo outro.
- Dura `TOOL_APPROVAL_TTL_MIN` (15). Até 5 esperando por conexão (`pedidos_demais`) e 20 por hora em cada ferramenta.
- Depois de recusado, vencido ou falho, o mesmo alvo só volta em 10 minutos. Mudança no registro não conta: dá para pedir na hora.
- 5xx ou queda no `DELETE` deixa a linha em `executing` (`exclusao_sem_desfecho`): ninguém repete até a pessoa conferir.
- A linha guarda ids, hash e horários: nem nome, nem impacto. A auditoria das duas ações leva `via` e `via_id` (`withAuditOrigin`).
- **O que não garante:** que a pessoa leu antes de clicar (RISK-016). A leitura e o `DELETE` não são uma transação: uma mudança nesse instante passa.
- **AC5:** `requestApproval` recusa tudo que não é `mcp`. Abrir ao chat é tirar essa trava em `registry.ts` e criar a rota dele, que chama
  `decideApproval` com `via: "assistant"`. O intervalo de 10 minutos é por `via_id`: em outra conversa ele não vale.

Sai como `tool_confirmation`: revogar, excluir a pessoa ou a organização, e a poda.

| Ferramenta | Permissões | Rota aprovada |
|---|---|---|
| `excluir_cliente` | `customer:delete`, `customer:read` | `DELETE /api/customers/:id` |
| `excluir_etiqueta` | `tag:manage`, `customer:read` | `DELETE /api/tags/:id` |
| `excluir_campo_adicional` | `custom_field:manage`, `customer:read` | `DELETE /api/custom-fields/:id`, com a chave em `confirm` |

O texto do impacto é o da tela (`src/lib/format/deletion-impact.ts`), nos dois lugares.

## Desfechos

`ok(dados)`, `refused(codigo)` (um portão não deixou) e `fail(codigo)` (não deu certo). Resposta da API que não é 2xx já
chega pronta em `response.failure`: só devolva. Do corpo do erro passam `error` e `code`; de 5xx, nada.

| Código | Quando |
|---|---|
| `conta_pendente`, `sem_permissao`, `organizacao_bloqueada`, `limite_do_plano`, `limite_de_chamadas`, `confirmacao_pendente`, `confirmacao_invalida`, `aguardando_decisao`, `cancelado_pela_pessoa`, `pedido_vencido`, `aprovacao_pendente`, `aprovacao_recusada`, `pedidos_demais` | recusa |
| `entrada_invalida`, `nao_encontrado`, `conflito` ou o código da API em minúsculas, `tempo_esgotado`, `resposta_grande_demais`, `desfecho_desconhecido`, `exclusao_falhou`, `exclusao_sem_desfecho`, `erro_interno` | erro |

`ALREADY_ASSIGNED` leva um motivo fixo: o texto da rota traz o nome do atendente. Código da API terminado em `_NOT_IN_PLAN` vira `limite_do_plano`, seja de que módulo for.

Texto escrito por gente de fora sai só em `thirdParty()` (em lista, `third_party_content` por item e um `aviso` só).
Lista sai por `pageOf` (50 por página, ou o tamanho pedido), por `routePage` (a página que a própria rota já cortou) ou
`pickList`, com `total` e `tem_mais`; formato inesperado é erro, nunca lista vazia. Documento sai por `maskDocument`
(só os dois últimos caracteres).

## Conjunto `basico`

Vale em toda conexão e não pede consentimento novo: não entra nele nada que seja dado pessoal de cliente.

| Ferramenta | Rota | Permissão | Devolve |
|---|---|---|---|
| `contexto_da_conexao` | `GET /api/me` | – | organização, papel, aplicativo, o que pode, áreas |
| `ler_plano_e_uso` | `GET /api/me` | – | situação; com `billing:read`, também plano, recursos, limites e uso |
| `listar_equipe` | `GET /api/team` | – | nome e papel |
| `listar_etiquetas` | `GET /api/tags` | `customer:read` | id, cor, uso e, como texto de terceiros, o nome |
| `listar_campos_adicionais` | `GET /api/custom-fields` | `customer:read` | id, rótulo, tipo e opções |
| `listar_numeros_de_whatsapp` | `GET /api/channels` | `channel:read` | id, nome, tipo, situação, padrão; nunca o número |

- `ler_plano_e_uso` sem `billing:read` diz só o que o aviso do topo da tela (`BillingBanner`) diz a todos.
- `GET /api/me` responde também a quem está bloqueado; `loadMe` aplica as recusas de `requireTenant`. Com um principal,
  a rota não escorrega para outra organização nem grava a escolha.

## Conjunto `clientes`

Dado pessoal de terceiros: só aparece com o interruptor do owner (`personal_data_enabled`), a área no teto e marcada na
conexão, relidos a cada pedido.

| Ferramenta | Rota | Permissão | Devolve |
|---|---|---|---|
| `buscar_clientes` | `GET /api/customers` | `customer:read` | 20 por página: id, situação, data e, como texto de terceiros, nome e etiquetas |
| `ler_cliente` | `GET /api/customers/:id` e `GET /api/custom-fields` | `customer:read` | situação, documento mascarado, sinais (tem e-mail, telefone confirmado, portal, equipe) e, como texto de terceiros, nome, etiquetas, observações e campos adicionais |

- **Nunca saem** telefone, e-mail, documento inteiro, troca de número em andamento nem a contagem de conversas.
- Só os campos adicionais **ativos**, como a ficha na tela: valor de campo arquivado fica de fora.
- A busca é a da tela: casa também com telefone, e-mail e documento, embora nenhum deles volte. Por isso dá para
  deduzir um deles por tentativa de trechos: a máscara reduz o que sai sozinho, não o que se pergunta.
- O nome de etiqueta vai como texto de terceiros porque a importação cria etiqueta a partir da planilha.
- Observações e campos adicionais são texto livre e vão como estão: o que a equipe escrever ali sai, inclusive um
  documento ou telefone.

Escrita (`clientes-escrita.ts`), com a trava de edição ligada na organização **e** na conexão:

| Ferramenta | Rota | Permissão (`customer:…`) | Confirma |
|---|---|---|---|
| `criar_cliente` | `POST /api/customers` | `create`, `read` | não |
| `atualizar_cliente` | `PATCH /api/customers/:id` | `update`, `read` | sim |
| `aplicar_etiqueta_no_cliente` | `PUT …/:id/tags/:tagId` | `update` | não |
| `remover_etiqueta_do_cliente` | `DELETE …/:id/tags/:tagId` | `update`, `read` | sim |

- **Só na tela:** telefone (a troca envia link por WhatsApp), e-mail (desfaz o acesso ao portal) e situação (corta o acesso).
- Campo não enviado fica como está; para esvaziar há `limpar` e `limpar_campos`, porque `null` vale ausente.
- Campo adicional chega em texto e é convertido pelo tipo da definição (`campos.ts`). Valor que a rota recusaria é recusado antes do resumo.
- `criar_cliente` pede também `customer:read` porque as definições dos campos vêm de uma rota que a exige.

## Conjunto `atendimento`

Atrás do interruptor de dados pessoais. As quatro consultas pedem `inbox:read`, e **quem vê qual conversa é da rota**
(`visibleConversation`, `30-caixa-de-entrada.md`): a ferramenta não repete a regra, e o que a pessoa não vê é
`nao_encontrado`. A relida é a cada chamada: conversa que muda de dono some no pedido seguinte.

| Ferramenta | Rota (`/api/inbox/…`) | Devolve |
|---|---|---|
| `listar_conversas` | `conversations` | 20 por vez (até 50), por cursor: situação, número, sinais e, como texto de terceiros, nome do contato, prévia, atendente e etiquetas |
| `ler_conversa` | `conversations/:id` | o mesmo, com o nome dado pela equipe e o do WhatsApp, o vínculo (cliente, equipe ou nenhum) e a janela de 24 h |
| `ler_mensagens` | `conversations/:id/messages` | da mais nova para a mais antiga, 20 por vez (até 50), 2.000 caracteres cada: direção, autor, tipo, situação e, como texto de terceiros, texto ou legenda, nome do autor, modelo e trecho citado |
| `listar_conversas_do_contato` | `conversations/:id/related` | as outras conversas visíveis do contato: situação, número e datas |

- **Nunca saem** telefone, arquivo, endereço, nome, tipo MIME ou tamanho de anexo, o motivo de falha do provedor, o
  cadastro vinculado (e-mail, telefone, campos) nem os candidatos a vínculo. `cliente_id` só com o nome que a rota
  mostrou (quem tem `customer:read`).
- **Limite:** na Cloud API, anexo sem legenda grava o nome do arquivo como texto (`whatsapp_cloud/normalize.ts`).
  `ler_mensagens` o tira de `texto`, mas a prévia da conversa e o trecho citado ainda o trazem, como na tela.
- Contato sem nome salvo nem de perfil sai com `nome: null`: a tela mostra o telefone, o assistente não.
- O texto da mensagem vai como está: telefone ou documento que alguém escreveu nela sai junto.
- Página por cursor (`tem_mais`, `proximo_cursor`), não por número. As mensagens de uma resposta têm teto de 120.000
  caracteres: acima disso a ferramenta pede à rota uma página menor, e o cursor continua certo.
- Ler não marca como lida: `…/read` não é ferramenta.
- No chat da equipe a mensagem tem teto de 128 KB somando as consultas (`34-assistente-chat.md`): uma página muito
  grande de `ler_mensagens` volta como `resposta_grande_demais`, e o modelo pede menos itens.

Escrita (`atendimento-escrita.ts`). Nenhuma envia mensagem. Todas pedem `inbox:read` e, menos `atribuir_conversa`, `inbox:reply`:

| Ferramenta | Rota (`/api/inbox/…`) | Mais permissão | Confirma |
|---|---|---|---|
| `assumir_conversa` | `POST conversations/:id/claim` | – | não |
| `atribuir_conversa` | `POST conversations/:id/assign` | `inbox:assign` | sim |
| `mudar_situacao_da_conversa` | `POST conversations/:id/status` | – | sim |
| `favoritar_mensagem` | `PUT messages/:id/favorite` | – | não |
| `renomear_contato` | `PATCH contacts/:id` | – | sim |
| `vincular_contato_a_cliente` | `POST contacts/:id/link` | `customer:update`, `customer:read` | sim |
| `salvar_contato_como_cliente` | `POST contacts/:id/customer` | `customer:create`, `customer:read` | não |

- **A guarda da rota** (`src/api/inbox.ts`) só abre ao assistente o que está em `INBOX_WRITABLE` (`routes.ts`): enviar, reenviar, abrir
  conversa, continuar por outro número e marcar como lida respondem `ASSISTANT_NOT_ALLOWED`.
- O contato é alcançado pelo id da **conversa**: o id dele não sai nas consultas.
- `atribuir_conversa` sem escolha devolve quem pode receber (`listar_equipe` não traz ids); `vincular_contato_a_cliente`, os clientes com
  o telefone do contato. Ligar a outro cliente, ou a alguém da equipe, é na tela.
- `favoritar_mensagem` só marca: tirar a estrela deixa a limpeza automática apagar a mensagem.

## Conjunto `organizacao`

Só consulta, sem o interruptor.

| Ferramenta | Rota | Permissão | Devolve |
|---|---|---|---|
| `ler_organizacao` | `GET /api/tenant` | – | nome, identificador, situação, acesso, exigência de 2FA |
| `ler_assinatura` | `GET /api/billing/subscription` | `billing:read` | plano, situação, prazos; nome de cobrança e documento mascarado (sem e-mail nem endereço) |
| `listar_faturas` | `GET /api/billing/invoices` | `billing:read` | 20 por página, das 50 da rota: valor, situação, forma e datas; nunca link, Pix ou boleto |
| `listar_auditoria` | `GET /api/audit` | `audit:read` | 25 por página (a da rota): ação, quando, origem, tipo do alvo e, como texto de terceiros, autor e aplicativo; nunca o `metadata` nem o id do alvo (a tela não o mostra) |

## Conjunto `conhecimento`

Pede consentimento (entra em `PERSONAL_DATA_SETS`) e nasce desligado, em conexão nova ou antiga. Quem decide se o
módulo está ligado é cada adaptador (`src/lib/mcp/sets.ts` e `src/lib/ai-chat/sets.ts`, cascas de `ceiling.ts`): o núcleo não lê `KNOWLEDGE_ENABLED`. As
duas ferramentas pedem `knowledge:read`; o alcance e os freios são da rota (`36-conhecimento.md`, "Pela
ferramenta").

| Ferramenta | Rota | Devolve |
|---|---|---|
| `listar_bases_de_conhecimento` | `GET /api/knowledge/bases` | id, nome e descrição |
| `buscar_na_base_de_conhecimento` | `GET /api/knowledge/search` | trechos numerados com a fonte; `external` |

## Conjunto `plataforma`

Só na conexão da plataforma (`31-mcp.md`) e no assistente do `/admin` (`34-assistente-chat.md`), só consulta, sem `permission`: quem autoriza é `requirePlatform`. Toda rota está em
`PLATFORM_READABLE` (`routes.ts`), e a definição que fugir dela não carrega.

| Ferramenta | Rota | Devolve |
|---|---|---|
| `ler_resumo_da_plataforma` | `GET /api/admin/overview` | contagens; nunca a de clientes |
| `listar_organizacoes` | `GET /api/admin/tenants` | nome, situação, plano, teste, pessoas na equipe |
| `ler_organizacao_da_plataforma` | `GET /api/admin/tenants/:id` | o mesmo, com assinatura, limites e uso |
| `listar_planos` | `GET /api/admin/plans` | preços, limites, recursos e organizações |
| `listar_usuarios_da_plataforma` | `GET /api/admin/users` | nome, e-mail, papel, situação, organizações |
| `ler_usuario_da_plataforma` | `GET /api/admin/users/:id` | o mesmo, com o papel em cada organização |

- **Fora sempre:** telefone, sessões, 2FA, motivo de banimento, etiquetas e campos da plataforma, id do provedor de pagamento.
- O e-mail das contas é a exceção à regra do `basico`: a plataforma é a controladora e aceita um termo próprio.

## Conjunto `portal`

Só no assistente do cliente (`34-assistente-chat.md`, "Assistente do portal"): nunca no MCP, nos agentes nem no `/app`. Só consulta.

| Ferramenta | Rota | Devolve |
|---|---|---|
| `contexto_do_portal` | `GET /api/portal/customer` | organização, nome e situação da pessoa, o que o assistente pode e não pode |
| `ler_meu_cadastro` | `GET /api/portal/customer` | nome, e-mail, telefone, situação e documento mascarado, só de quem conversa |

- Nenhuma recebe id. `PORTAL_READABLE` (`routes.ts`) tem essa rota só; rota nova ali passa por `requirePortalTenant` e não escreve.
  `GET /api/portal/me` fica fora: não passa por ele e traz as outras organizações da pessoa.
- O principal tem `scope: "portal"`, `userId` nulo e `portal: { portalUserId, customerId }`. `requirePortalAuth` troca só a leitura da
  sessão: e-mail verificado, telefone e exclusão agendada valem igual. Fora de `GET` e da lista, 403 `ASSISTANT_NOT_ALLOWED`; ficha que
  não é a da conta, 401. `requireAuth` recusa este principal, e `requirePortalAuth`, os outros.
- O uso de clientes e os contadores do mês não saem: contá-los lê tabelas dos clientes dos owners. O limite aparece sem uso.

## `tool_call`

Uma linha por chamada: origem (`via`, `via_id`), pessoa, ferramenta, categoria, desfecho, código, duração e
`run_id` dos agentes. **Nunca** argumento nem resultado. RLS por `scopedPolicy` com `FORCE`; retenção em
`TOOL_CALL_RETENTION_DAYS` (90). Pessoa excluída sai da linha; organização excluída leva as linhas dela.

## Peso da lista

O `tools/list` entra em toda conversa. Régua de 3,5 bytes por token, com teto em `registry.test.ts`: `basico` e
`plataforma` 2.500, consultas de um conjunto 3.000, conjunto com as travas 5.000, conexão completa 11.000.

## Criar uma ferramenta

Passo a passo em `docs/context/receitas.md`, "Criar uma ferramenta de assistente".
