# Núcleo de ferramentas

- **Escopo:** Como uma ferramenta de assistente é definida, escolhida, executada e registrada. Serve ao MCP, ao chat e aos agentes
- **Specs relacionadas:** `docs/specs/mcp/spec-ferramentas.md` (contrato), `spec-seguranca.md`; `docs/specs/assistant-chat/spec.md` e `docs/specs/agentes/spec.md` ("Impacto no MCP")
- **Paths do código:** `src/lib/tools/`, `src/db/schema/tools.ts`, `src/lib/lgpd/tool-data.ts`

## Estado atual (fases M2, M3, M4 e M7)

Pronto: definição, invariantes, seleção, execução, despachante, erros, `tool_call` e as consultas de seis conjuntos:
`basico` (seis), `clientes` (duas), `atendimento` (quatro), `organizacao` (quatro), `conhecimento` (duas, KB2) e `plataforma` (seis). É do **núcleo**: não lê variável de módulo nem importa `src/lib/mcp/`, e segue de pé com ele apagado.
Usam-no o `/api/mcp` e o chat da equipe (`34-assistente-chat.md`, "Ferramentas"), este só com as de escopo `tenant`.

Ainda fechado de propósito: confirmação por código e por clique (M5) e pedido de exclusão (M6). Uma ferramenta que dependa disso responde `erro_interno` e **não escreve**.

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
| `testing.ts` | `runForTest`: roda uma ferramenta com a API respondida à mão |
| `catalog/` | As ferramentas, um arquivo por conjunto |

## O caminho de uma chamada

`runTool(tool, args, { principal, access, budget })` nunca lança e devolve o desfecho já limpo:

1. **Entrada.** `null` vale ausente e caractere invisível sai antes. Inválida: `entrada_invalida` com o campo e a dica,
   sem gastar limite e sem linha em `tool_call`.
2. **Limite.** O da origem (`budget`, do adaptador) e o `hourlyLimit` da ferramenta.
3. **Acesso, de novo.** Conjunto, trava, permissão, `only` e `audience`: chamar pelo nome o que não foi listado é recusa.
4. **Simulação.** Com `principal.run.dryRun`, escrita responde `simulado` e não chama nada.
5. **Execução.** `ctx.call("rota", { params, query, body })` só alcança rota declarada e passa por **toda** a cadeia da
   API (`requireAuth`, tenant, permissão, plano, `read_only`). A permissão da ferramenta só decide se ela aparece.
6. **Registro.** Escrita em que nenhuma rota auditou grava `tool.write_executed`; toda chamada grava uma linha em `tool_call`.

O despachante monta o pedido do zero (nenhum cabeçalho de fora), confere o tipo de cada `:param`, espera 50 s e lê até
2 MB. Escrita que passa do prazo conta como feita na auditoria, porque a rota pode ter terminado.

**Cuidado com `runAs`:** o que nasce lá dentro herda o principal (`AsyncLocalStorage`). O despachante aquece antes os
módulos que carrega sob demanda; singleton novo com temporizador ou conexão (fila, pool) precisa do mesmo.

## Desfechos

`ok(dados)`, `refused(codigo)` (um portão não deixou) e `fail(codigo)` (não deu certo). Resposta da API que não é 2xx já
chega pronta em `response.failure`: só devolva. Do corpo do erro passam `error` e `code`; de 5xx, nada.

| Código | Quando |
|---|---|
| `conta_pendente`, `sem_permissao`, `organizacao_bloqueada`, `limite_do_plano`, `limite_de_chamadas` | recusa |
| `entrada_invalida`, `nao_encontrado`, `conflito` ou o código da API em minúsculas, `tempo_esgotado`, `resposta_grande_demais`, `erro_interno` | erro |

Código da API terminado em `_NOT_IN_PLAN` vira `limite_do_plano`, seja de que módulo for.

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
| `listar_etiquetas` | `GET /api/tags` | `customer:read` | id, nome, cor e uso |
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
  `listar_etiquetas` (`basico`) ainda o devolve solto.
- Observações e campos adicionais são texto livre e vão como estão: o que a equipe escrever ali sai, inclusive um
  documento ou telefone.

## Conjunto `atendimento`

Só consulta, atrás do interruptor de dados pessoais. As quatro pedem `inbox:read`, e **quem vê qual conversa é da rota**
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
