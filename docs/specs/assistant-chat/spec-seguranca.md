# SPEC: segurança, limites, auditoria e LGPD do assistente

- **Parte de:** `docs/specs/assistant-chat/spec.md`
- **Herda:** tudo de `docs/specs/mcp/spec-seguranca.md` que vale para o núcleo de ferramentas
  (lista negra de rotas, `third_party_content`, `quoted()`, `textForModel`, projeção por lista
  branca, rota como única autoridade). Este arquivo trata do que o chat acrescenta.
- **Origem:** as 20 lições de robustez do ZAP CRM BR (`092`) e o desenho do assistente da
  plataforma de lá; a análise das quatro bibliotecas (`spec-referencias.md`).
- Toda fase roda `/security-review`, feito por modelo diferente do que escreveu.
- **Revisão de segurança do desenho** em 2026-12-24, por modelo diferente do que escreveu: 28
  achados, nenhum crítico, todos tratados (`spec.md`, "Revisão de segurança do desenho").

## O que muda em relação ao MCP

| | MCP | Chat nativo |
|---|---|---|
| Quem roda o modelo | O aplicativo de fora | O Bizu, com chave e custo próprios |
| Identidade | Token OAuth por conexão | Sessão de cookie da tela |
| Confirmação | Código que o modelo devolve | Clique da pessoa, na conversa |
| Onde fica a conversa | No aplicativo | No banco do Bizu (dado pessoal novo) |
| Custo | Nenhum para a plataforma | Por mensagem, com risco de abuso |
| Portal | Fora | Dentro, atrás de interruptor |

Daí as ameaças novas: custo, vazamento de conversa, chave de provedor, resposta do modelo
exibida no navegador, e gente de fora da equipe (portal) falando com o modelo.

## Ameaças e controles

| Ameaça | Controle | Teste |
|---|---|---|
| Ler a conversa de outra pessoa (mesma organização ou outra) | `thread-store.ts` é o único leitor, e toda função recebe o dono; RLS por tenant por baixo; id de outro dono é 404; conversa nunca aparece em rota de gestão | `tests/db/ai-chat-isolation.test.ts` (duas pessoas, dois tenants, toda rota com id) |
| Cliente reescrever o histórico, as instruções ou as ferramentas | Corpo `strictObject` com só a mensagem nova; histórico do banco; instruções e ferramentas montadas no servidor (C13) | `ai-chat-contract.test.ts` (chave extra é 400) |
| Modelo confirmar a própria escrita | Código nunca sai do banco nem é aceito com `via: "assistant"`; quem consome é a rota de clique, que recusa o principal e está na lista negra do despachante (C14) | `confirmation.test.ts` do núcleo, ampliado; `ai-chat-decisions.test.ts` |
| Navegador forjar os argumentos confirmados | A rota de clique não tem corpo: os argumentos vêm da parte gravada, e o registro está preso ao hash deles e do estado | `ai-chat-decisions.test.ts` |
| Clique reaproveitado, cruzado ou em corrida (dois cliques, duas abas, id de outra conversa, clique durante um turno) | Decisão sob trava da conversa, recusada com turno em curso; registro amarrado a pessoa, organização, origem e conversa; um pendente por mensagem; `pending_continue` rende uma continuação, e a mensagem, cinco | idem |
| Dizer "feito" sem ter feito | Registro com desfecho (`executing`, `executed`, `failed`); só `executed` é lido como feito; queda no meio vira "desfecho desconhecido" | idem; `tests/db/approval.test.ts` |
| Texto injetado disparar escrita que a pessoa não vê | No chat **toda** escrita pede clique (C31), também as cinco ferramentas que no MCP executam direto | `ai-chat-decisions.test.ts` (as cinco abrem cartão e nada é gravado) |
| Modelo excluir | A ferramenta só abre o pedido; a rota de exclusão está na lista negra; executa o clique, com a sessão da pessoa (C15, MCP D31) | `tests/db/approval.test.ts` do núcleo, com a origem `assistant` |
| Injeção de prompt por conteúdo (WhatsApp, cadastro, anexo, instrução do owner mal escrita) | Abaixo, "Injeção de prompt" | `third-party.test.ts` do núcleo; `ai-chat-injection.test.ts` |
| Exfiltração pela resposta exibida (imagem ou link com dado na URL) | Markdown sem imagem e sem HTML; **só link interno é clicável**, e endereço externo aparece inteiro, como texto (C26); nenhuma ferramenta devolve link ou endereço montado com dado | `markdown.test.tsx` |
| XSS pela resposta do modelo | `react-markdown` sem `rehype-raw`; texto de terceiros nos cartões é texto puro; a CSP do app não muda | `markdown.test.tsx` |
| Chave de provedor vazar | Cifrada em repouso com `aad` por organização e provedor; nunca devolvida por API; só `keys.ts` a lê; nunca em log, erro, auditoria ou Sentry; nenhuma ferramenta alcança `/api/ai/*` | `keys.test.ts`; teste de arquitetura; `request-logger.test.ts` ampliado |
| Chave da organização usada por outra organização | `aad = ai:<tenantId>:<provider>`: o texto cifrado de um tenant não decifra em outro; RLS na tabela | `tests/db/ai-keys.test.ts` |
| SSRF pela configuração de provedor | A organização não informa endereço (C7); cada módulo tem o endereço fixo; o teste de chave usa o mesmo endereço | teste de arquitetura dos provedores |
| Custo: uma organização ou um cliente do portal esgota o gasto de todos | Vaga do mês reivindicada antes da chamada; teto diário; fatia por organização; limite diário por cliente do portal; mensagens por minuto; turnos simultâneos; teto de passos, de saída e de duração; teto de custo e de histórico por turno; teto de continuações; contagens sob trava | `tests/db/ai-budget.test.ts` (corrida no limite) |
| Custo sem medida | Modelo sem preço não roda com a chave da plataforma; `ai_usage` gravado em todo desfecho | `usage.test.ts` |
| Cair em chave paga pela plataforma sem ninguém decidir | Chave da organização inválida nunca cai para a da plataforma (C6); o modelo reserva roda com a mesma origem de chave do original (C29) | `resolve.test.ts`, `run.test.ts` |
| Ferramenta do provedor abrir saída (busca, código, URL) | Nenhuma é registrada (C9); teste varre os módulos | teste de arquitetura dos provedores |
| Assistente do `/admin` alcançar dado de tenant ou escrever | As travas de MCP D24: escopo `platform`, só `GET`, só `platform_owner` com 2FA conferido de forma explícita (sem depender de `NODE_ENV`), lista nominal | `tests/db/mcp-platform.test.ts` do núcleo, com a origem `assistant` |
| Cliente do portal alcançar outro cliente ou a equipe | Escopo `portal`: só `GET`, só `PORTAL_READABLE` (uma rota, com `requirePortalTenant` e sem escrita), nenhuma rota com id; as barreiras de `requirePortalAuth` rodam iguais; `requireAuth` recusa principal de portal | `tests/db/ai-chat-portal.test.ts` |
| Operador personificando lê ou gasta a conversa de alguém, aceita termo, liga o chat ou grava chave | Chat recusado em sessão personificada (C27); `blockWhileImpersonating` em toda mutação; senha em todo interruptor que liga | `ai-chat-isolation.test.ts`, `ai-chat-contract.test.ts` |
| Conversa ou conteúdo em log | Nenhum texto de mensagem, argumento, resultado ou prompt em log, auditoria ou Sentry; erro do provedor passa por `classifyError` e só o código segue; `streamText` com `onError` próprio e telemetria desligada (o padrão do AI SDK é `console.error` do erro, que carrega o corpo do pedido) | `request-logger.test.ts` ampliado; `run.test.ts` espiona `console.*` |
| Abuso de tamanho | Corpo de 64 KB; texto de `AI_MAX_INPUT_CHARS`; 500 mensagens por conversa; desfecho de ferramenta de 8 KB na gravação | `ai-chat-contract.test.ts` |
| Módulo ligado por engano | Três níveis desligados (instalação, organização, portal); feature de plano | `ai-chat-disabled.test.ts` |
| Anexo lido ou apagado por colega pela rota de arquivos | Rota própria de anexo; `/api/files*` recusa `owner_type = ai_message` (AC9) | `ai-chat-attachments.test.ts` (colega da mesma organização recebe 404) |
| Sessão revogada, pessoa removida ou teto baixado no meio do turno, ou entre o pedido e o clique | Relido antes de cada passo e de cada ferramenta (C34); `access` recalculado no clique | `ai-chat-turn.test.ts`, `ai-chat-decisions.test.ts` |
| Aviso aceito em uma organização valer em outra | `ai_notice_acceptance` por pessoa, escopo e organização (C33) | `ai-chat-isolation.test.ts` |
| Um 403 do provedor derrubar a chave da organização | Só 401 confirmado pelo teste da chave invalida; `UPDATE` preso à linha lida | `keys.test.ts` |
| Dados sem dono com o módulo desligado | Poda, exportação e exclusão de `ai_*` no núcleo (C32) | `check:module-removal -- ai_chat`; `ai-chat-lgpd.test.ts` |

## Injeção de prompt

Fontes de texto que um terceiro controla e que chegam ao modelo: mensagens de WhatsApp,
cadastros (nome, observações, campos adicionais), **anexos** (texto dentro de imagem e PDF) e, no
portal, **a própria pessoa que conversa**, que não é da equipe.

Defesa estrutural, a única em que a spec confia:

- **Não existe ferramenta de saída** (MCP D11), e no chat também não existe ferramenta do
  provedor que busque ou envie algo (C9).
- **Escrever e excluir dependem de um clique** que o modelo não alcança (C14, C15, C31). No chat
  **toda** escrita abre cartão, também as cinco ferramentas que no MCP executam direto. Um texto
  que convença o modelo consegue, no máximo, um cartão que a pessoa vê e cancela.
- **A resposta exibida não carrega nada de fora** (C26): sem imagem, sem HTML, e endereço externo
  só como texto, inteiro, sem clique.
- **No portal o assistente só lê os dados de quem conversa.** Convencê-lo a "mostrar tudo" mostra
  o próprio cadastro.

Redução de risco, que ajuda e não garante: `third_party_content` e `quoted()` do núcleo;
`textForModel` como neutralizador único; o bloco fixo das instruções dizendo que conteúdo é dado;
instruções do owner delimitadas e antes do fecho fixo; resultado de ferramenta antigo fora do
histórico.

O que **não** é defesa: o texto das instruções, a "boa vontade" do modelo, filtros de palavra na
entrada da pessoa (não há nenhum, de propósito: dão falsa segurança e barram uso legítimo).

Vazamento das instruções: o prompt de sistema **não é segredo**. Nada nele pode ser sensível:
sem chave, sem id interno além do necessário, sem regra de negócio que não possa ser lida. As
instruções do owner são avisadas na tela como "o assistente pode repetir este texto a quem
conversa com ele", o que importa no portal.

## Isolamento

- **Entre organizações:** `tenant_id` em todas as tabelas `ai_*` de tenant, `enableRLS()` e
  policy; toda query dentro de `withTenant` (`withScope` nas de escopo misto). As ferramentas
  passam pelo despachante e herdam `withTenant` das rotas.
- **Entre pessoas da mesma organização:** a RLS do Bizu é por tenant, não por pessoa. A
  privacidade da conversa (C18) é garantida na aplicação: `thread-store.ts` é o único arquivo que
  consulta `ai_thread` e `ai_message` (teste de arquitetura), e não existe função dele sem o
  dono. A exceção é `src/lib/lgpd/ai-data.ts`, que apaga e exporta por dono (C32). Fica registrado como limite conhecido em `tech/16-bugs-riscos.md`.
- **Plataforma:** conversa do `/admin` tem `tenant_id` nulo e só é lida em escopo de plataforma,
  pelo dono.
- **Portal:** dono é `portal_user_id` mais `customer_id`. Trocar de organização no portal troca a
  lista.
- **Anexos:** só o dono da conversa os lê, pela rota do chat. A rota de arquivos do Bizu recusa
  `owner_type = ai_message` (`spec-conversa.md`, "Anexos").

## Limites

| Limite | Padrão | Chave |
|---|---|---|
| Mensagens por minuto | `AI_RATE_PER_MIN` (10) | pessoa (equipe, plataforma ou portal) |
| Turnos simultâneos | 2 (1 no portal) | pessoa |
| Passos por mensagem | `AI_MAX_STEPS` (8) | turno |
| Chamadas de ferramenta por mensagem | 16 | turno |
| Continuações por mensagem | 5 | mensagem |
| Custo por turno (chave da plataforma) | `AI_TURN_BUDGET_USD` (0,50) | turno |
| Histórico por passo | 48.000 tokens | turno |
| Escritas por ferramenta | 20 por minuto | pessoa |
| Pedidos de exclusão | 5 pendentes e 20 por hora | pessoa e organização (`budgetKey`) |
| Mensagens do mês | `ai_messages_month` do plano | organização |
| Gasto do dia (chave da plataforma) | `AI_DAILY_BUDGET_USD`, com `AI_TENANT_DAILY_SHARE_PCT` | plataforma; organização |
| Portal, por cliente | `portal_daily_per_customer` (20 por dia) | cliente |
| Cadastro de chave própria | 5 por minuto | organização |
| Tentativas de senha (`confirmIdentity`) | 5 por minuto | pessoa |
| Limites das rotas chamadas pelas ferramentas | os de hoje | `clientKey` devolve a `budgetKey` do principal: pessoa e organização, nunca a conversa (conversa nova não zera limite) |

Todos no `rateLimit` do Bizu (store de `RATE_LIMIT_STORE`; Postgres em produção), com falha
fechada se o store cair. Nenhum é por IP. O limite de mensagens não devolve a tentativa quando a
resposta é 5xx (`spec-modelo.md`).

## Auditoria

- **A pessoa é o ator.** Escrita feita por ferramenta sai em `audit_log` com `via = assistant` e
  `via_id` = a conversa (colunas criadas pela spec do MCP). `/app/auditoria` mostra "via
  assistente".
- `tool_call`: uma linha por chamada, sem argumentos nem resultado, com `via = assistant`.
  Alimenta "Atividade" em `/app/configuracoes/ia`.
- Ações novas: `ai.setting_updated`, `ai.terms_accepted`, `ai.key_saved`, `ai.key_removed`,
  `ai.key_invalidated`, `ai.model_created`, `ai.model_updated`, `ai.model_deleted`,
  `ai.platform_setting_updated`. `metadata` só com ids e enums.
- **Conversar não gera linha de auditoria** (seria volume e não diz nada); o que fica é
  `ai_usage`, sem conteúdo.
- Apagar a conversa não apaga a auditoria das ações feitas nela: `via_id` fica como referência
  solta, de propósito.

## LGPD

O que a pessoa escreve e o que as ferramentas devolvem é enviado ao provedor de IA (OpenRouter e
os fornecedores atrás dele, Anthropic, OpenAI, xAI, Google), fora do país. A organização é a
controladora dos dados dos seus clientes e decide; no chat do `/admin` a controladora é a
plataforma.

- **Termo do owner** (`terms.ts`, versionado): aceito ao ligar; a versão fica em
  `ai_tenant_setting`. Texto novo de sentido diferente sobe a versão e desliga o chat até novo
  aceite.
- **Aviso da pessoa** (`ai_notice_acceptance`, por pessoa, escopo e organização, C33): no
  primeiro uso em cada organização, e de novo quando a
  versão sobe. Diz o que vai ao provedor, que a conversa fica guardada e por quanto tempo, e que
  a resposta pode errar. No portal o aviso é o do portal, com o nome da organização.
- **Interruptor de dados pessoais de terceiros**, do owner, com `confirmIdentity`: sem ele o
  assistente não tem os conjuntos `clientes` e `atendimento`.
- **Mínimo necessário:** as projeções por lista branca do núcleo; resultado antigo fora do
  histórico; nada além do tipo e do id da tela.
- **Provedor:** no OpenRouter, roteamento só para fornecedor que não guarda nem treina com os
  dados (`data_collection: "deny"`; o pacote envia, e a escolha da rota não foi provada, por falta
  de chave). **Proposta (AC0), a decidir pelo proprietário:** `store: false` na OpenAI e na xAI, que
  guardam a resposta por padrão. O guia avisa que a camada gratuita do Gemini usa os dados para
  melhorar produtos. Nos provedores diretos vale o contrato de API de cada um, que o guia lista com
  a data da conferência; quem publica o produto confirma.
- **Base de dados nova:** `ai_thread` e `ai_message` são dado pessoal (o texto da pessoa e o que
  ela consultou). Linhas novas em `docs/context/lgpd.md`:

| Dado | Tabelas | Prazo | Quem apaga | Base |
|---|---|---|---|---|
| Conversas com o assistente | `ai_thread`, `ai_message`, `file` (`owner_type = ai_message`) | Até a pessoa apagar; no máximo `AI_THREAD_RETENTION_DAYS` (180) sem mensagem nova | A pessoa; `maintenance.prune`; `lgpd.delete`; remoção da pessoa da equipe; exclusão do cliente (portal); exclusão da organização | Execução de contrato |
| Uso de IA (sem conteúdo) | `ai_usage`, `ai_usage_month` | `AI_USAGE_RETENTION_DAYS` (400) | `maintenance.prune`; exclusão da organização | Legítimo interesse (cobrança e segurança) |
| Configuração e termo | `ai_tenant_setting` | Enquanto a organização existir | Exclusão da organização | Execução de contrato |
| Chave própria de provedor | `ai_provider_key` | Até o owner remover | Owner; exclusão da organização | Execução de contrato |
| Aceite do aviso de IA | `ai_notice_acceptance` | Enquanto a pessoa e a organização existirem | `lgpd.delete`; exclusão da organização | Legítimo interesse (prova do aviso) |

- **Exportação** (`lgpd.export`): `conversas-com-o-assistente.json`, com as conversas da pessoa
  (título, datas, mensagens, nome das ferramentas usadas). Sem chave, sem prompt de sistema. Só
  das organizações em que a pessoa ainda está: as de onde saiu foram apagadas na remoção. Pessoa
  do portal: o mesmo, pela exportação do portal.
- **Exclusão**, sempre por chamada explícita de `src/lib/lgpd/ai-data.ts` (a conta é
  anonimizada, não apagada, e o `ON DELETE CASCADE` de `user_id` não dispara):
  - anonimizar a pessoa (`lgpd.delete`) apaga as conversas dela, os anexos e os aceites; a linha
    de `ai_usage` perde o ator (`ON DELETE SET NULL`) e fica como contagem;
  - **remover a pessoa da equipe (`removeMember`) apaga as conversas dela naquela organização**
    (decisão PC10): ninguém mais poderia lê-las, e elas guardam dados de clientes de onde a
    pessoa já não trabalha;
  - excluir o cliente apaga as conversas do portal daquele cliente **naquela organização** (por
    `customerId`, nunca por `portalUserId`, que apagaria as de outras organizações). O gancho
    fica em `deleteCustomerIn`, na mesma transação, e cobre os três caminhos que a chamam: a
    tela, o `claim` de telefone e a remoção de membro com ficha ligada. `ON DELETE CASCADE` em
    `ai_thread.customer_id` é a segunda camada;
  - excluir a organização apaga tudo de `ai_*` do tenant.
- **Com o módulo desligado ou a pasta apagada, poda, exportação e exclusão continuam rodando**
  (C32). As tabelas ficam, e por isso quem cuida delas é o núcleo, como o schema.
- **Dado de terceiros dentro da conversa:** se a pessoa pediu a lista de clientes, nomes ficam
  gravados na mensagem. Por isso a retenção curta, o corte de 8 KB por desfecho e a conversa
  privada. Excluir um cliente **não** varre as conversas da equipe atrás do nome: fica como
  limite conhecido, coberto pelo prazo de 180 dias, e descrito em `lgpd.md`.
- **Texto legal:** `privacidade.md` ganha o parágrafo do assistente (o que vai ao provedor, quem
  liga, prazo) e `LEGAL_VERSIONS` sobe, junto com a mudança do MCP se as duas saírem na mesma
  versão.
- **Pendência que a spec não resolve:** parecer jurídico sobre transferência internacional,
  mais forte com o portal (QC6).

## CSP, CSRF e proxy

- **CSP:** nenhuma origem nova. O navegador só fala com a própria origem (`connect-src 'self'`);
  quem fala com o provedor é o servidor. `img-src` continua aceitando `https:` para o resto do
  app, e por isso o chat não renderiza imagem (C26).
- **CSRF:** todas as rotas ficam depois do `csrfGuard`, com `sameOrigin` nas de escrita. Não há
  rota pública nem token em URL.
- **Nenhum token consumido em GET:** confirmação e aprovação são `POST` de um botão.
- **Proxy:** `X-Accel-Buffering: no` e as rotas `…/chat` fora da compressão do Caddy; sem isso a
  resposta chega em blocos. Item do roteiro manual e de `tech/14-deploy.md`.
- **Cache:** `Cache-Control: no-store` em toda rota do módulo.

## Falha fechada

- `AI_CHAT_ENABLED` diferente do texto `true`: 404 em tudo, sem revelar o recurso.
- `AI_PROVIDERS` vazio, provedor não registrado, modelo desligado ou sem preço (na chave da
  plataforma), chave ausente: o turno não começa.
- Plano sem a feature, limite ausente (vale zero), organização desligada ou sem termo aceito:
  recusa.
- Store do rate limit ou banco fora: recusa, nunca "deixa passar".
- `AI_DAILY_BUDGET_USD` igual a `0`: chave da plataforma desligada.
- Falha ao gravar a mensagem da pessoa: o turno não começa. Falha ao abrir a linha de `ai_usage`
  com a chave da plataforma: o turno não começa. Falha ao fechá-la: o turno segue (C12), o erro
  vai para `logError`, e a linha conta pelo teto do turno.
- O 2FA do chat do `/admin` é conferido na rota, sem depender de `NODE_ENV`.
- O modelo reserva nunca troca a chave da organização pela da plataforma (C29).
- Erro do provedor nunca leva o corpo original à pessoa, ao modelo de reserva ou ao log.

## Riscos aceitos e registrados

| Risco | Por que é aceito | Onde fica |
|---|---|---|
| A pessoa confirma ou aprova sem ler | O cartão mostra o registro real e o impacto, um por vez; é o risco do diálogo da tela | `tech/16-bugs-riscos.md` |
| Privacidade entre pessoas da mesma organização é da aplicação, não da RLS | Loja única com teste de arquitetura; RLS por pessoa pediria um segundo parâmetro de sessão em todo o projeto | `tech/16-bugs-riscos.md` |
| O teto diário pode ser ultrapassado por turnos simultâneos | É rede de segurança; o excesso é limitado por turnos em curso × `AI_TURN_BUDGET_USD` | `tech/23-billing-planos.md` |
| Turno em curso se perde no reinício do processo | Processo único e sem Redis; a mensagem fica marcada e a pessoa repete | `tech/16-bugs-riscos.md` |
| Nome de cliente excluído pode ficar em conversa da equipe até o prazo | Conversa privada e com 180 dias; varrer texto livre não é confiável | `lgpd.md` |
| Um clique a mais em escrita simples (favoritar, etiquetar) | Decisão PC9: uma regra só contra texto injetado, fácil de testar | guia |
| Depois de sessão revogada, a chamada ao modelo já em curso termina | A conferência é antes de cada passo e de cada ferramenta: nenhuma ferramenta roda depois | `tech/16-bugs-riscos.md` |
| Endereço externo na resposta não é clicável | Decisão PC11: a pessoa copia; link com dado na URL é canal de vazamento | guia |
| O modelo erra ou inventa | Não decide nada sozinho; mostra a ferramenta usada; aviso permanente | guia |
| Pacote do OpenRouter é da comunidade | Versão exata, módulo isolado em uma pasta, teste de contrato; trocar por `@ai-sdk/openai-compatible` é uma pasta | `spec-referencias.md` |
| Instruções do owner podem piorar o assistente | Não dão poder: o alcance é o das ferramentas | guia |
