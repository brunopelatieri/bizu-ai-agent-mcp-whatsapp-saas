# Changelog

Todas as mudanças relevantes deste projeto ficam aqui. O formato segue o
[Keep a Changelog](https://keepachangelog.com/pt-BR/1.1.0/) e o versionamento segue o
[SemVer](https://semver.org/lang/pt-BR/). Em `0.x`, uma versão menor pode trazer mudança
incompatível: leia sempre a seção **Migração** antes de atualizar um projeto derivado
(`docs/context/atualizar-template.md`).

## [Não lançado]

### Adicionado

- **Exemplos dos agentes (fase EV1 de `docs/specs/agentes/`)**.
  - Aba "Exemplos" no editor do agente: pedido e resposta ideal, escritos à mão, importados de um JSONL ou criados com
    "Virar exemplo" a partir de um teste ou de uma execução. Todo exemplo nasce rascunho; só o aprovado vai ao modelo
    (até 8 e 6.000 caracteres), e vale na próxima execução, sem publicar versão.
  - Rotas `/api/agents/:id/examples…` e `POST /api/agents/runs/:runId/promote`, com `agent:manage`; o suporte personificado
    não lê. Nenhuma ferramenta MCP nova.
  - Módulo `agent_tuning`, desligado por padrão: `AGENT_TUNING_ENABLED` (exige `AGENTS_ENABLED=true`).
  - **Migração:** `npm run db:migrate` (`0052`, tabela `agent_example`).
- **O assistente cria e edita, com confirmação (fase AC4 de `docs/specs/assistant-chat/`)**.
  - Na conversa do `/app`, cada alteração vira um cartão com o que vai mudar, **Confirmar** e **Cancelar**. Nada é gravado sem o clique da
    dona da conversa; escrever outra coisa cancela o pedido. São as onze ferramentas de `clientes` e `atendimento` do MCP.
  - Nasce desligado: interruptor "Deixar o assistente criar e editar" em `/app/configuracoes/ia`, com a senha. No `/admin` e no portal o
    assistente continua só consultando.
  - Rotas `POST /api/ai/threads/:id/confirmations/:confirmationId/{confirm,refuse}`. `AiSettings` ganha `writeEnabled`.
  - O resultado de uma consulta ao atendimento só volta ao modelo na pergunta em que foi lido: a conversa pode ter mudado de atendente.
  - **Migração:** nenhuma no banco. O termo e o aviso do assistente passam a falar da edição (`2026-12.3`): o chat **para de responder** em
    cada organização até o owner aceitar o termo de novo, com a senha, e cada pessoa aceita o aviso no próximo uso. Ferramenta de
    escrita própria com `confirmation: "none"` deve declarar `preview`, senão o cartão mostra os argumentos crus
    (`docs/context/receitas.md`). No MCP, erro 5xx em uma escrita passa a dizer que ela pode ter sido gravada.
- **Exclusão pedida pelo assistente e aprovada na tela (fase M6 de `docs/specs/mcp/`)**.
  - Pelo MCP, o assistente pede para excluir um cliente, uma etiqueta ou um campo adicional (`excluir_cliente`, `excluir_etiqueta`,
    `excluir_campo_adicional`). Ele nunca exclui: a pessoa da conexão decide em Configurações → Assistentes → "Aprovações", com o registro
    e o impacto lidos na hora. O menu mostra quantos pedidos esperam.
  - Só com "Pedir exclusão" ligado na organização e na conexão; as duas travas nascem desligadas. A auditoria mostra a exclusão "via
    assistente" e a decisão (`tool.approval_decided`).
  - Rotas `/api/me/assistants/approvals`, `…/count` e `…/:id/{approve,refuse}`. Variável `TOOL_APPROVAL_TTL_MIN` (15).
  - **Migração:** `0051` (tabela `tool_approval`): rode `npm run db:migrate`. Quem já tinha ligado "Pedir exclusão" nas duas travas passa a
    ver as ferramentas sem novo aceite. Ferramenta própria de exclusão muda `approval` para `{ action, route, target }` e chama
    `ctx.requestApproval(id)`.
- **Assistente do cliente no portal (fase AC8 de `docs/specs/assistant-chat/`)**.
  - O cliente ativo conversa em `/portal/assistente` e consulta só o próprio cadastro, com o documento mascarado. Não altera nada, não
    envia anexo e não escolhe o modelo. A equipe não lê estas conversas; o owner vê quantas mensagens foram enviadas.
  - O owner configura em `/app/configuracoes/ia`, "Portal do cliente": interruptor (com a senha), instruções, modelo, mensagens por
    cliente por dia e teto do mês. As mensagens gastam a cota do plano, ou a chave própria.
  - O aviso ao cliente (`portalNotice` em `src/lib/ai-chat/terms.ts`) foi aprovado em 2026-12-26. Mudou o texto no projeto derivado?
    Ponha `APPROVED` em `false` até aprovar o seu: com ele, ninguém liga o recurso.
  - Rotas `/api/portal/ai/{config,notice,threads,chat}`; `/api/portal/me` ganha `ai` com o módulo ligado. Ferramentas novas
    `contexto_do_portal` e `ler_meu_cadastro`, só aqui: nada muda no MCP.
  - **Migração:** nenhuma no banco. `AiChatModule` (`src/api/ai-chat.ts`) ganha `portalRoutes` e `portalInfo`, e `AiSettings` e
    `AiTenantUsage` ganham `portal`: ajuste se o projeto derivado os usa.
- **Teste de agentes em simulação e registro das execuções (fase AG2 de `docs/specs/agentes/`)**.
  - No editor de `/app/agentes`, o agente roda como quem testa: consulta com as permissões da pessoa e **não grava nada**. Mostra
    passos, tokens e custo, compara duas configurações e abre "o que vai ao modelo". "Execuções" lista o que rodou.
  - `POST /api/agents/:id/playground` (resposta em NDJSON) e `…/playground/preview`, com `agent:manage`; `GET /api/agents/runs[/:runId]`,
    `POST …/stop` e `DELETE …/content`. O conteúdo só aparece para a pessoa da execução e para o proprietário; o suporte personificado
    não lê nada.
  - Cota `agent_runs_month`, teto do dia, do mês e por execução conferidos antes de chamar o modelo; acesso relido durante a execução.
  - LGPD: exportação `execucoes-de-agentes.json`; conteúdo apagado em 30 dias e registro em 90 (`AGENT_RUN_CONTENT_RETENTION_DAYS`,
    `AGENT_RUN_RETENTION_DAYS`), e junto com o cliente, a conversa, a saída da equipe ou a conta.
  - **Migração:** `0050` (tabelas `agent_run` e `agent_run_step`, e valores novos em `ai_usage`): rode
    `npm run db:migrate`. Fila nova (`agent.sweep`): rode `npm run jobs:install`. Quem ajustou o `docker/caddy/Caddyfile` acrescenta
    `/api/agents/*/playground` à linha `@compressible`, senão a resposta chega de uma vez. Nenhuma ferramenta MCP nova.
- **Assistente da administração (fase AC6 de `docs/specs/assistant-chat/`)**.
  - O proprietário da plataforma, com 2FA, conversa em `/admin/assistente` ou no painel (`Ctrl+J`) e consulta o resumo, as
    organizações, os planos e as contas da equipe. Só consulta; não vê os clientes das organizações.
  - Nasce desligado: liga-se em `/admin/ia`, aba "Assistente", com termo próprio, senha e código. Rotas em
    `/api/admin/ai/{settings,config,notice,threads,chat}`; `/api/me` ganha `ai.adminChat`.
  - Usa a chave da plataforma e os tetos do dia e do turno; não gasta a cota de nenhuma organização.
  - **Migração:** nenhuma no banco. `AiChatModule` (`src/api/ai-chat.ts`) ganha `adminInfo`, `AiChatConfig.usage` pode ser
    `null` e `adminNav` recebe um objeto: ajuste se o projeto derivado os usa.
- **Edição pelos assistentes de terceiros, com confirmação (fase M5 de `docs/specs/mcp/`)**.
  - Onze ferramentas no `/api/mcp`. Clientes: criar, atualizar, aplicar e remover etiqueta. Atendimento: assumir, atribuir, mudar a
    situação, favoritar, renomear contato, vincular a cliente e salvar como cliente. Nenhuma envia mensagem nem exclui registro.
  - O que troca ou tira algo só sai com um código de uso único, preso à conexão, aos argumentos e ao estado lido. Variável nova:
    `TOOL_CONFIRMATION_TTL_MIN` (5). `MCP_RATE_WRITE_PER_MIN` (20) passa a valer.
  - Só para a organização e a conexão com "Criar e editar" ligado. **Quem já tinha marcado as duas opções ganha as ferramentas ao
    atualizar**; para evitar, desligue antes em Configurações → Assistentes.
  - `listar_etiquetas` devolve o nome da etiqueta dentro de `third_party_content`.
  - **Migração:** `npm run db:migrate` (`0049`, tabela `tool_confirmation`).

- **Troca do modelo de vetores de uma base de conhecimento (fase KB3 de `docs/specs/agentes/`)**.
  - Cartão "Modelo de vetores" na tela da base: opções com a estimativa de tokens e custo, andamento e cancelamento.
    `GET/POST /api/knowledge/bases/:id/reindex` e `POST .../reindex/cancel`, com `knowledge:manage`.
  - Job `knowledge.reindex`, retomável: a base continua respondendo com o modelo antigo até a virada, que é uma
    transação só. Uma troca por base a cada 24 horas; o gasto entra em `ai_usage` e no teto do dia.
  - **Migração:** nenhuma no banco. Fila nova (`knowledge.reindex`): rode `npm run jobs:install` ao atualizar.
    Nenhuma ferramenta MCP nova.

### Alterado

- **Correção (segurança): a mensagem citada vem só da própria conversa** (caixa de entrada e `ler_mensagens` do MCP).
  - A ingestão procurava a citada em todo o número, e a leitura unia só pelo id: a prévia podia trazer texto de outra conversa,
    inclusive de uma que a pessoa não pode ver.
  - **Migração:** nenhuma. Um vínculo cruzado já gravado deixa de aparecer.
- **Correção: CNPJ alfanumérico aceito nos dados de faturamento** (formato da Receita Federal em vigor desde julho de 2026).
  - `isValidCnpj` (`src/lib/schemas/billing.ts`) aceita letras `A-Z` nas 12 primeiras posições, com valor ASCII menos 48 no módulo 11;
    os 2 dígitos verificadores seguem numéricos e os CNPJs numéricos continuam valendo. O documento é gravado sem máscara e em maiúsculas.
  - CPF e CNPJ com letra ou palavra sobrando (`CNPJ 11.222…`) passam a ser recusados: antes as letras eram descartadas em silêncio.
  - No `/app/assinatura`, o campo do documento abre o teclado de texto quando o tipo é CNPJ.
  - O boleto do Checkout do Stripe pode não aceitar o formato novo (não confirmado na documentação deles): ver o README do módulo.
  - **Migração:** nenhuma (a coluna `billing_profile.document` é `text` sem restrição).
- **Porta local do Postgres: de `15437` para `42432`** (`docker-compose.yml`, `.env.example` e documentação).
  - A `15437` é a porta dos projetos já derivados do template: com um deles de pé na mesma máquina, o template não subia
    sem `docker-compose.override.yml`. Projeto derivado novo herda a `42432`; se tiver outro na máquina, troque a porta dele.
  - **Migração:** troque a porta em `DATABASE_URL` e `DIRECT_URL` do `.env.local` e rode `docker compose up -d`, que recria o
    contêiner com o mesmo volume (os dados ficam). Quem já usa `docker-compose.override.yml` para a porta não precisa mudar nada.
- **Portas locais do Mailpit: SMTP de `1025` para `42025` e interface de `8025` para `42825`** (`docker-compose.yml`,
  `.env.example`, o padrão de `SMTP_PORT` em `src/lib/env.ts` e documentação), pelo mesmo motivo. Produção não muda: o
  `compose.prod.yml` já define `SMTP_PORT`.
  - **Migração:** troque `SMTP_PORT` no `.env.local` para `42025`, rode `docker compose up -d` e abra a caixa de e-mails em
    `http://localhost:42825`.
- **Postgres e Mailpit de desenvolvimento escutam só em `127.0.0.1`** (`docker-compose.yml`). Antes ficavam abertos a toda a
  rede, com as senhas de exemplo. **Migração:** `docker compose up -d`. Quem acessa o banco local de outra máquina troca o
  endereço no `docker-compose.override.yml`.
- **Trava contra corrida nos limites de clientes e membros (bloco Q de `docs/specs/pre-producao/spec.md`, Q1)**.
  - A conferência do limite e a gravação de `customers` e `members` correm na mesma transação, sob `pg_advisory_xact_lock` por
    organização e métrica (`withinLimit`, `src/lib/billing/limits.ts`): com uma vaga só e pedidos simultâneos, passa um e os outros
    recebem o 403 `PLAN_LIMIT_REACHED` de sempre. Vale para o cadastro pela equipe, "salvar contato como cliente", o autocadastro do
    portal (e a abertura do `claim`), o convite e o aceite. A confirmação do `claim`, o reenvio, o cancelamento e a remoção não tomam a
    trava (não ocupam vaga). Plano sem limite na métrica não toma a trava (ver a correção do pool, abaixo).
  - `assertWithinLimit` segue só conferindo (`custom_roles`); canais e organizações por dono mantêm as travas que já tinham. Ordem das
    travas do projeto: limite, número, conta ou ficha, pedido (`docs/context/tech/23-billing-planos.md`).
  - Sem mudança de regra, mensagem nem código de erro. **Migração:** nenhuma.
- **Correção: pool de conexões travado por seções que seguram uma conexão e pedem outra (RISK-015)**.
  - O pool é de 10 conexões e o Better Auth usa o mesmo. A trava de `members` (Q1) e `createOrganizationWithinLimit` (anterior) seguravam uma
    conexão em transação enquanto o Better Auth pedia outra: com 10 pedidos simultâneos o acesso ao banco do processo parava até reiniciar.
  - `nestedSection` (`src/db/nested-section.ts`) limita a 3 quantas dessas seções rodam ao mesmo tempo, com a fila sem conexão;
    `withinLimitNested` (`members`) não abre transação quando o plano não tem limite. O `lock_timeout` de 15 s da primeira versão da Q1 saiu.
    Sem mudança de regra, mensagem nem código de erro. **Migração:** nenhuma.
- **Ajustes do proprietário no bloco T (2026-11-14)** sobre a ligação manual e o `claim` de `docs/specs/pre-producao/spec.md`:
  - O link do `claim` segue a mesma cascata dos outros pedidos (Cloud, depois QR Code), também depois de falha e no reenvio
    (CL-3 revista; risco aceito como na D-13).
  - O `claim` nunca apaga a ficha com conta no portal, ligada a uma pessoa da equipe ou bloqueada: o pedido nem abre, e a
    confirmação confere de novo (CL-7, CL-13).
  - Ligar a ficha à equipe à mão só vale para quem tem o telefone confirmado no sistema; a lista só traz essas pessoas e o `PUT`
    recusa as demais com 409 `TEAM_MEMBER_NOT_LINKABLE` (TL-1).
  - A exclusão de ficha foi para `src/lib/tenant/customer-deletion.ts` e a limpeza dos pedidos para
    `src/lib/phone/verification-records.ts`: sem ciclo de importação nem o aviso `INEFFECTIVE_DYNAMIC_IMPORT` do build.
  - **Migração:** nenhuma.

### Adicionado

- **Consultas do atendimento pelo assistente (fase M4 de `docs/specs/mcp/`)**.
  - `listar_conversas`, `ler_conversa`, `ler_mensagens` e `listar_conversas_do_contato`, só com o interruptor de dados
    de clientes ligado: cada pessoa lê o que já vê na tela; sem telefone nem arquivos; texto marcado como de terceiros.
  - Ler pelo assistente não marca a conversa como lida.
  - O assistente de chat passa a oferecer a área "Atendimento", desligada até o proprietário marcar.
  - **Migração:** nenhuma. Conexão que já tinha marcado "Atendimento" passa a ver as ferramentas sem novo consentimento.
- **Consultas de clientes e da organização pelo assistente (fase M3 de `docs/specs/mcp/`)**.
  - `buscar_clientes` e `ler_cliente`, só com o interruptor de dados de clientes ligado pelo proprietário: sem telefone
    nem e-mail, documento mascarado e texto do cadastro marcado como de terceiros.
  - `ler_organizacao`, `ler_assinatura`, `listar_faturas` e `listar_auditoria`, com a permissão que a tela já exige.
  - **Migração:** nenhuma. Conexão que já tinha marcado essas áreas passa a ver as ferramentas sem novo consentimento.
- **Ferramentas da base de conhecimento (segunda parte da fase KB2)**: conjunto `conhecimento`, com `listar_bases_de_conhecimento` e
  `buscar_na_base_de_conhecimento`, para os assistentes conectados por MCP. Os trechos saem numerados, com a fonte.
  - Aparece na tela "Assistentes" só com o módulo `knowledge` ligado, sempre desligado: nenhuma conexão o ganha sem a pessoa ligar.
    Quem já o tinha marcado antes desta versão passa a ter as ferramentas.
  - `GET /api/knowledge/search` passa a atender o principal de ferramenta, com os mesmos freios da tela; sessão personificada segue
    recusada. Um agente sem execução é recusado.
  - **Migração:** nenhuma.
- **Núcleo de ferramentas dos assistentes (fase M2 de `docs/specs/mcp/`)**, em `src/lib/tools/`, fora do módulo MCP.
  - `/api/mcp` passa a listar e chamar seis consultas (contexto da conexão, plano e uso, equipe, etiquetas, campos
    adicionais e números de WhatsApp), pela mesma cadeia de permissões da tela. Nenhuma escreve.
  - Tabela `tool_call`: uma linha por chamada, sem argumento nem resultado, podada em `TOOL_CALL_RETENTION_DAYS` (90).
  - `GET /api/assistants/activity` (só o proprietário) e o componente "Atividade dos assistentes", em `/app/configuracoes/assistentes`.
  - Ação de auditoria `tool.write_executed`, para a escrita por ferramenta que a rota não auditou (nenhuma existe ainda).
  - **Migração:** `npm run db:migrate` (`*_nucleo_ferramentas`). Rota nova que grava reprova
    `src/lib/tools/blocked-routes.test.ts` até ser classificada, também em projeto derivado.
- **Autorização de assistentes por MCP (fase M1a de `docs/specs/mcp/`)**, módulo opcional e desligado (`MCP_ENABLED`).
  - Provedor OAuth 2.1 na instância da equipe, conexão por pessoa, organização e aplicativo, e `/api/mcp` com uma
    ferramenta, `contexto_da_conexao`. As telas são da M1b, abaixo. ChatGPT e Grok reais seguem sem prova.
  - `requireAuth` reconhece o principal de ferramenta (`src/lib/auth/principal.ts`), que só existe em processo. Permissões
    `assistant:connect` e `assistant:manage`, feature `mcp` e limite `mcp_connections`.
  - Trocar a senha, sair da equipe, ser banido ou excluir a conta revoga as conexões. LGPD e retenção de 90 dias incluídas.
  - Better Auth e pacotes `@better-auth/*` na `1.7.32`, versão exata.
  - **Migração:** `npm install`, `npm run db:migrate` (migration `mcp_autorizacao`) e `npm run db:seed` para os planos de exemplo
    ganharem a feature `mcp`. Projeto com planos próprios inclui a feature e o limite `mcp_connections` pelo `/admin`. Projeto que
    usa plugin próprio do Better Auth confere o schema dele contra a `1.7.32`. Detalhe em `docs/context/tech/31-mcp.md`.

- **Telas e gestão das conexões de assistentes (fase M1b de `docs/specs/mcp/`).**
  - `/autorizar-assistente`, `/app/configuracoes/assistentes` e `/admin/assistentes`; e-mail `assistant-connected`;
    guia `docs/guides/mcp-conexao.md`; uso de `mcp_connections` em `/app/assinatura`.
  - Auditoria com `via` e `via_id` e o filtro por origem. `/api/me` devolve `modules.mcp`.
  - Sem sessão, o `authorize` leva ao login por `next`, e a pessoa volta ao pedido depois do 2FA.
  - A política de privacidade cita os assistentes: `LEGAL_VERSIONS` `2027-01` pede **novo aceite de todos**.
  - **Migração:** `npm run db:migrate` (migration `mcp_audit_via`). Deploy por stack: as variáveis `MCP_*` entraram em
    `x-app-environment`; atualize o arquivo da stack.

- **Conexão da plataforma por assistentes (fase M7 de `docs/specs/mcp/`)**, desligada por padrão.
  - O proprietário da plataforma, com 2FA ligado, conecta um assistente à administração e consulta resumo, organizações, planos e
    contas (seis ferramentas). Nada escreve, e os clientes das organizações nunca saem.
  - Interruptor e termo em `/admin/assistentes` (`PUT /api/admin/assistants/platform`, com senha); desligar revoga todas. Em
    `/autorizar-assistente`, "Plataforma (administração)" só aparece para quem cumpre as travas.
  - `requireAuth` e `requirePlatform` aceitam esse principal só nos `GET` de `PLATFORM_READABLE` (`src/lib/tools/routes.ts`).
  - **Migração:** nenhuma.

- **Ferramentas de consulta no assistente de chat (fase AC3 de `docs/specs/assistant-chat/`).**
  - O assistente consulta os dados da organização em nome da pessoa, com as permissões dela: equipe, etiquetas, clientes, assinatura,
    auditoria e base de conhecimento. Nada é alterado. Cada consulta aparece na conversa, e a busca na base mostra as "Fontes".
  - Em `/app/configuracoes/ia`, o owner escolhe as áreas (todas nascem desligadas) e libera os dados pessoais, com a senha. "Atividade" mostra o
    que foi consultado, por quem e quando, sem o conteúdo (`GET /api/ai/activity`).
  - Modelo sem a capacidade "Ferramentas" em `/admin/ia` segue só conversando.
  - **Migração:** nenhuma no banco. O termo e o aviso do assistente passam a falar da consulta e dos anexos (`2026-12.2`): o chat **para de
    responder** em cada organização até o owner aceitar o termo de novo, com a senha, e cada pessoa aceita o aviso no próximo uso.
    A política de privacidade também: `LEGAL_VERSIONS` `2027-02` pede **novo aceite de todos**.
- **Anexos no assistente de chat (fase AC9 de `docs/specs/assistant-chat/`).**
  - Imagem (PNG, JPEG, WebP) e PDF, até 4 por mensagem e 20 páginas de PDF somadas, só em modelo que tem a capacidade
    no catálogo (`/admin/ia`). Botão, arrastar e colar, no painel e na página.
  - O anexo é privado como a conversa: sai só por rota própria, e `/api/files*` passa a recusar `owner_type = ai_message`.
    Sai junto na exclusão, na poda e na retenção. Projeto derivado que já usava esse `owner_type` precisa renomeá-lo.
  - **Migração:** nenhuma. O arquivo conta no limite `storage_mb` do plano.

- **Chave própria da organização para a IA (fase AC7 de `docs/specs/assistant-chat/`)**.
  - Em `/app/configuracoes/ia`, o owner cadastra, troca e remove a chave de cada provedor, com senha e 2FA. A chave é testada antes de
    salvar, fica cifrada e presa à organização, e a tela só mostra os quatro últimos caracteres.
  - Com ela, as mensagens não gastam a cota do plano nem o teto diário da plataforma. Recusada pelo provedor, ela para as conversas
    com aviso: nunca cai para a chave da plataforma, nem no modelo reserva. Vale também para os vetores da base de conhecimento.
  - `rotateCredentials()` recifra as chaves, e a exclusão da organização as apaga.
  - Correção: modelo de vetores não é mais oferecido como modelo de conversa.
  - **Migração:** `npm run db:migrate` (migration `0045`).

- **Cadastro de agentes (fase AG1 de `docs/specs/agentes/`)**, módulo opcional e desligado (`AGENTS_ENABLED`).
  - Telas em `/app/agentes` (lista, editor com salvamento automático, versões) e `/app/configuracoes/agentes`
    (termo, teto da organização e uso). Nenhum agente roda ainda, e não há ferramentas até o núcleo do MCP.
  - Permissões `agent:read`, `agent:run`, `agent:manage` e `agent:arm`; features `agents`, `agent_automation` e
    `agent_auto_reply`; limites de plano novos.
  - Exportação e exclusão de dados (LGPD) cobrem os agentes com o módulo ligado ou não.
  - **Migração:** `npm run db:migrate` (migration `0043`) e `npm run db:seed` para os planos de exemplo ganharem a feature
    `agents`. Projeto com planos próprios inclui a feature e o limite `agents` pelo `/admin`. Detalhe em
    `docs/context/tech/35-agentes.md`.

- **Orçamento de contexto para os agentes de código (`docs/specs/otimizacao-contexto/`, fases CT1 a CT6)**.
  - Tetos em bytes, cada um com o motivo, em `docs/context/orcamento.json`; `npm run context:budget` mede e `npm run context:check`
    reprova, também no CI. Registro das medições em `docs/context/contexto-medicoes.md`.
  - A rule se edita só em `.claude/rules/`; o `.cursor/rules/` se gera com `npm run rules:sync` e `npm run rules:check` confere no CI.
  - Menos contexto carregado: índice, `CLAUDE.md`, rules e skills menores, `status.md` só com o estado (relato em
    `status-historico.md`) e "Mapa do arquivo" nos documentos grandes. Receita de "domínio novo" em `docs/context/receitas.md`.
  - **Migração:** `.cursor/rules/*.mdc` passam a ser gerados. Dê `description:` e `paths:` a cada rule sua, rode `npm run rules:sync`
    e depois `npm run context:check`; o que passar de um teto se move, se divide ou muda o teto (`docs/context/ai-engineering.md`,
    "Adaptar para um novo projeto"). `.mdc` seu, sem par em `.claude/rules/`, ganha a rule lá ou entra em `HANDWRITTEN`
    (`scripts/rules-sync.mjs`).
- **Busca na base de conhecimento (primeira parte da fase KB2)**: `GET /api/knowledge/search` e o cartão "Testar busca" na tela da base, que mostra os trechos, a origem e a relevância. Busca exata por vetor, com teto de 100.000 trechos, corte por distância (0,69, proposta medida a confirmar) e falha distinta de resultado vazio. Os agentes e o assistente ainda não usam a base.
  - Cada busca gera um vetor da pergunta, medido em `ai_usage` e sujeito ao teto do dia; a pergunta vai ao provedor de vetores e não é gravada. Recusada em somente leitura e na personificação.
  - **Migração:** nenhuma.
- **Base de conhecimento, bases e ingestão (fase KB1 de `docs/specs/agentes/`)**, módulo `knowledge` opcional e desligado por padrão.
  - `/app/conhecimento` e `/api/knowledge/*`: bases, envio de TXT, Markdown, CSV, JSON, PDF ou texto digitado, preparo em job (trechos de texto, aviso de dado pessoal, vetores), conferência dos trechos, busca literal e exclusão.
  - Permissões `knowledge:read` e `knowledge:manage`; feature de plano `knowledge` e limites `knowledge_bases` e `knowledge_documents`, em que **vazio vale zero**; exportação e exclusão LGPD.
  - Vetores na camada de modelo (`embedModel`, `ai_model.kind = embedding`) em `openrouter`, `openai` e `google`.
  - **Migração (obrigatória, mesmo com o módulo desligado):** o Postgres passa a ser a imagem de `docker/postgres/` (`postgres:16-alpine` com pgvector). Volume que já existe: reconstrua o serviço, rode `CREATE EXTENSION IF NOT EXISTS vector;` no `template1` e no banco, **e só então** `0044_base_conhecimento` (`docs/context/atualizar-template.md`). Postgres gerenciado precisa oferecer o pgvector. Variáveis `KNOWLEDGE_*` e `POSTGRES_IMAGE`, opcionais. Dependência nova: `unpdf`.
- **Camada de modelo de IA (fase AC1 de `docs/specs/assistant-chat/`)**, módulo opcional e desligado por padrão. Ainda não há conversa: é a base do assistente.
  - `src/lib/ai/`: provedores `openrouter`, `anthropic`, `openai`, `xai` e `google` em pastas removíveis, chamada única ao modelo com reserva, medição de custo, cota de mensagens por
    mês e tetos de gasto por dia, por organização e por resposta.
  - Tela `/admin/ia` e rotas `/api/admin/ai/{providers,models,usage}`. Feature de plano `ai_chat` e limite `ai_messages_month`, em que **vazio vale zero**. `GET /api/me` ganha `usage` e `ai`.
  - **Migração:** `0041_camada_modelo_ia` (tabelas `ai_model`, `ai_usage`, `ai_usage_month`). Variáveis `AI_*`, todas opcionais. Dependências novas: `ai` e cinco pacotes de provedor.

- **Assistente de IA em `/app` (fase AC2 de `docs/specs/assistant-chat/`)**, módulo opcional e desligado por padrão. Conversa sem ferramentas: ainda não consulta nem altera dados.
  - Painel (Ctrl/Cmd+J) e página `/app/assistente`, com conversas privadas de cada pessoa. A resposta termina no servidor mesmo com a aba fechada. O owner liga em `/app/configuracoes/ia`,
    aceitando um termo com a senha; cada pessoa aceita um aviso no primeiro uso.
  - Rotas `/api/ai/*`, permissões `ai_chat:use` e `ai_chat:manage` (só owner), `ai.chat` em `GET /api/me`. Remoção: `npm run check:module-removal -- ai_chat`.
  - LGPD: conversas na exportação, na exclusão (conta, cliente, organização e saída da equipe) e na poda (`AI_THREAD_RETENTION_DAYS`). A exclusão passa a limpar também o uso de IA.
  - **Migração:** `0042_assistente_chat` (tabelas `ai_thread`, `ai_message`, `ai_tenant_setting`, `ai_notice_acceptance`). Dependências novas: `@ai-sdk/react`, `react-markdown` e `remark-gfm`.
    `LEGAL_VERSIONS` subiu para `2026-12`: **todas as pessoas aceitam os textos de novo** no próximo acesso. Quem tem Caddyfile próprio: tire `/api/ai/chat` da compressão.

- **Atendimento: continuar a conversa por outro número (bloco X de `docs/specs/pre-producao/spec.md`, fase X2)**.
  - Botão "Continuar por outro número" na faixa "Janela de 24 horas encerrada" e em "Também neste contato", em `/app/atendimento` e `/admin/atendimento`: o diálogo mostra o nome do número de
    saída, pede o texto e abre a conversa nova com o mesmo contato. O número que não serve aparece desabilitado com o motivo (desconectado, janela de 24 horas encerrada, contato já atendido por
    outra pessoa naquele número).
  - Rotas novas, nos dois escopos: `GET .../conversations/:id/transfer-channels` e `POST .../conversations/:id/transfer` (`{ channelId, text, clientId }`), com `inbox:reply`. O servidor revalida
    tudo, respeita a visibilidade por pessoa e a janela de 24 horas do número de destino, e não envia duas vezes o mesmo `clientId`. Auditoria `inbox.conversation_continued`.
  - **Migração:** nenhuma mudança de banco, de variável nem de dependência.

- **Atendimento: seletor de emoji no composer (bloco X de `docs/specs/pre-producao/spec.md`, fase X3)**.
  - Botão de emoji ao lado do clipe, nos dois escopos: painel com busca em português, categorias, **recentes** (os 16 últimos) e **tom de pele**, que fica aberto para inserir vários e devolve o foco ao
    campo ao fechar (Escape, clique fora). Entra na posição do cursor ou sobre a seleção, nunca parte um emoji e respeita o limite de caracteres; mesma regra de bloqueio do campo.
  - Dependências novas, versões fixadas: `frimousse` `0.4.0` e, só de desenvolvimento, `emojibase-data` `18.0.0` (com o peer `emojibase`). O painel é um `React.lazy` carregado na primeira abertura.
  - **Nada sai do servidor**: os dados ficam em `public/emojibase/pt/` (copiados por `npm run emoji:sync`, versionados), a CSP segue com `connect-src 'self'`. Novo `src/components/ui/popover.tsx`.
  - Recentes e tom de pele ficam no `localStorage` do navegador, por usuário (`bizu:emoji:*`).
  - **Migração:** projeto derivado roda `npm install`; nenhuma mudança de banco nem de variável.

- **Atendimento: filtro de número na URL e "Também neste contato" (bloco X de `docs/specs/pre-producao/spec.md`, fase X1)**.
  - A lista de conversas (`/app/atendimento` e `/admin/atendimento`) guarda o número escolhido na URL como `?canal=<id do canal>`: sobrevive a recarregar e a voltar, e a URL leva só o id do
    canal. Id inválido, de canal que não existe ou de outro escopo cai em "todos", sem erro, e sai da URL. Abrir conversa, voltar à lista e iniciar conversa mantêm o filtro.
  - Painel do contato com a seção "Também neste contato": as outras conversas do mesmo contato, em outros números, com o selo do número, a situação e a data; clicar abre a conversa.
    Nova rota `GET /api/inbox/conversations/:id/related` (`inbox:read`) e `GET /api/admin/inbox/conversations/:id/related` (plataforma): só as conversas que a pessoa pode ver
    (`visibleConversation`), com os cinco campos da seção, nunca dono, prévia, contador, nome nem telefone. Sem outra conversa, a seção não aparece.
  - **Migração:** nenhuma.

- **Importação de clientes pelo link do Google Planilhas (bloco I de `docs/specs/pre-producao/spec.md`, fase I3)**.
  - No diálogo "Importar planilha", ao lado de soltar o arquivo: colar o link de uma planilha compartilhada como "qualquer pessoa com o link". O servidor baixa o CSV
    (`POST /api/customers/import/google-sheets`, `customer:create`) e a tela segue pelo mesmo leitor, prévia, contadores e lotes da I2.
  - Guarda de SSRF: o servidor **nunca busca o link colado**. Extrai só o id da planilha e o da aba, monta o endereço em `https://docs.google.com`, segue redirecionamento
    à mão só para `docs.google.com` e `doc-XX-XX-sheets.googleusercontent.com` (onde o Google entrega a exportação hoje), confere e fixa os IPs (nunca faixa interna nem metadados),
    sem cookies, com tempo limite e teto de 10 MB contado enquanto lê. Novo `isPublicIp` (`src/lib/net/public-ip.ts`).
  - Planilha privada, inexistente, aba que não existe, grande demais ou que não é texto têm mensagem do que fazer (422), sem repassar a resposta do Google. Rate limit próprio
    `customer-import-google` (10 por 10 minutos por pessoa e organização). Nada do link nem da planilha em log ou auditoria.
  - `apiFetchBytes` (`src/lib/api/client.ts`): `apiFetch` para rota que responde com bytes, com o mesmo tratamento de erro.
  - **Migração:** nenhuma. Projeto derivado que bloqueia saída de rede precisa liberar `docs.google.com` e `*.googleusercontent.com` (porta 443) para usar o recurso.

- **Importação de clientes por planilha: rota e tela (bloco I de `docs/specs/pre-producao/spec.md`, fase I2)**.
  - `POST /api/customers/import` (`customer:create`): lotes de até 500 linhas, cada uma pelas regras do cadastro (`customerSchema`, telefone, unicidade por organização). Resposta por linha:
    `created`, `duplicate` (número já cadastrado ou repetido no arquivo; **nunca atualiza** a ficha existente, sem `claim` nem mensagem), `invalid` (com o motivo) ou `limit`. `GET /api/customers/import/quota` devolve as vagas do plano.
  - O limite do plano vale na trava de `customers` (novo `withinLimitRoom`): com poucas vagas entram as primeiras linhas e as demais saem `limit`, mesmo com lotes simultâneos e cadastros manuais no meio. O lote é uma transação com instruções
    em conjunto (um `INSERT` por lote), sem segurar a trava por mais que dezenas de milissegundos nem pedir outra conexão do pool.
  - Telefone importado nasce `team`; liga à pessoa da equipe só pelo telefone **confirmado** dela (o e-mail nunca liga). Etiquetas existentes são ligadas; as novas só por quem gerencia etiquetas, até 100.
  - Corpo próprio de até 5 MB, rate limit `customer-import` (40 por 10 minutos), auditoria `customer.imported` só com contagens, sem dado de cliente em resposta, auditoria ou log.
  - Diálogo "Importar planilha" em `/app/clientes`: prévia, contadores, "cabem N de M", progresso com cancelar e a lista das linhas não importadas depois do resultado.
  - **Migração:** nenhuma.

- **Leitura de planilha para a importação de clientes (bloco I de `docs/specs/pre-producao/spec.md`, fase I1)**.
  - `src/lib/spreadsheet/`: leitor de CSV (delimitador `,` `;` ou tab, UTF-8 ou Windows-1252, aspas e quebra de linha dentro de aspas, apóstrofo preservado) e de XLSX
    (aba com coluna de telefone), modelo para baixar e a lista das colunas (`phone`, `name`, `email`, `document`, `tags`, `notes`, com apelidos em português). Roda no navegador;
    célula com fórmula é só texto; tetos de 10 MB, 10.000 linhas e 2.000 caracteres por célula; bomba de zip recusada antes de descomprimir.
  - Dependência nova: `read-excel-file` `9.3.14` (versão fixada), só em import dinâmico. Rota e tela são da fase I2.
  - **Migração:** nenhuma. Rode `npm install`.

- **Telefone que já existe: `claim` do autocadastro do portal (bloco T de `docs/specs/pre-producao/spec.md`, P3, D-1)**.
  - O autocadastro com o número de uma ficha que já existe responde como sempre e abre o pedido `purpose = claim`, com os dados da
    ficha nova em `payload`. **Confirmado o link na sessão do portal de quem se cadastrou, a ficha antiga é apagada** (contatos,
    conversas, mensagens e arquivos) e a nova nasce com o número confirmado. Auditoria `customer.deleted_by_phone_claim` e e-mail
    `customer-deleted-by-phone-claim` aos owners.
  - Sem rota pública; a liberação à mão nunca fecha `claim` (409 `CLAIM_LINK_ONLY`); o pedido vencido é encerrado pela manutenção
    e o `payload` some.
  - A equipe não pede `claim` (decisão do proprietário): continua com 409 `PHONE_IN_USE`, e o diálogo diz como trocar o número da
    ficha existente ou excluí-la. A fila de clientes mostra o `claim` sem "Liberar".
  - **Migração:** `0040_telefone_claim` (coluna `payload`, `purpose` com `claim`, dois `CHECK`s e um índice único parcial). Rode
    `npm run db:migrate`.
- **Ligar a ficha de cliente à pessoa da equipe, à mão (bloco T de `docs/specs/pre-producao/spec.md`, D-9)**.
  - `PUT /api/customers/:id/team-link` (`customer:update`, fora da personificação, auditada como `customer.team_linked` com
    `via: manual`): só pessoa da equipe desta organização (404 de outra), nunca a si mesmo (403 `SELF_LINK`), uma ficha por pessoa e
    uma pessoa por ficha (409 `TEAM_MEMBER_HAS_CUSTOMER` / `CUSTOMER_ALREADY_LINKED`). `GET /api/customers/:id/team-candidates`
    (`customer:read` + `customer:update`) lista id, nome, papel e se já tem ficha.
  - **A ligação decide o que a remoção apaga (D-11):** removida a pessoa da equipe, ou excluída a conta, a ficha ligada à mão sai
    como a ligada pelo telefone, e dela só os contatos do telefone confirmado da pessoa.
  - Tela: cartão "Pessoa da equipe" na ficha sem ligação, com o diálogo que avisa o que a ligação muda e mostra o papel de cada pessoa.
  - **Migração:** nenhuma.
- **Retenção de mensagens, fase R3b: tela do `/admin` (bloco R de `docs/specs/pre-producao/spec.md`)**; só tela sobre as rotas da R2, sem migration e
  **sem código que apague mensagem** (a limpeza continua só no job diário, com `MESSAGE_RETENTION_ENABLED=true`). Fecha o bloco R.
  - Cartão "Retenção de mensagens" em `/admin/tenants/:id` (`TenantRetentionCard`): para cada tipo de canal, o que vale em cada limite (mensagens, dias,
    favoritas) e de onde vem ("fixado para esta organização", "padrão do sistema" ou "nenhum limite definido"), o piso de idade e a última limpeza
    (quando rodou e as contagens, ou "Nunca rodou.").
  - Edição da política, só para o `platform_owner` (o suporte lê): cada limite tem três opções distintas, herdar o padrão (`null`), sem limite (`0`) ou um
    número de 1 até o teto (`RETENTION_LIMIT_MAX`); vazio e `0` em "definir" são recusados na tela. Com a retenção ligada, salvar um limite
    mais apertado pede confirmação, mostrando de quanto para quanto.
  - Prévia sob demanda do que a limpeza faria agora (idade, contagem, favoritas rebaixadas, arquivos, lote cortado): não apaga nada e usa a política já
    gravada. Aviso de estado: retenção desligada (política gravada, nada é apagado) ou ligada (roda uma vez por dia e apaga sem volta; favorita e piso não saem).
  - Cartão "Retenção de mensagens da plataforma" em `/admin/configuracoes`: só leitura, com os padrões do sistema e a prévia.
  - Arquivos novos: `src/lib/inbox/retention-format.ts` (módulo puro), `src/components/admin/retention-scope.tsx` e `retention-card.tsx`.
  - **Migração:** nenhuma.
- **Retenção de mensagens, fase R2 (bloco R de `docs/specs/pre-producao/spec.md`)**: a limpeza. **Com `MESSAGE_RETENTION_ENABLED=true`, mensagens são
  apagadas sem volta.**
  - Serviço `src/lib/inbox/retention.ts`: por organização (e plataforma) e tipo de canal, nas fases idade, contagem (o teto vale para o escopo
    inteiro) e favoritas acima do teto (perdem a estrela e só somem no ciclo seguinte), com o piso de idade nas três, `MESSAGE_RETENTION_BATCH_LIMIT`
    por fase e `truncated`. Apaga a mídia da mensagem (linha `file` e objeto depois do commit); a conversa esvaziada fica, e a prévia do texto sai sempre que a última mensagem da conversa é apagada.
  - Prévia (`dryRun`) pelo mesmo código da execução: conta o que seria apagado, sem alterar nada, mesmo com a retenção desligada.
  - Job diário `inbox.retention` (04:45 UTC, fila `exclusive` com `singletonKey`); uma organização que falha não impede as outras.
    `scheduleDefinitions` aceita `singletonKey`.
  - Rotas `/api/admin/retention/*`: política efetiva por organização e tipo de canal, gravar a política (só `platform_owner`, auditada como
    `admin.retention_policy_updated`), prévia e última execução. A tela é a R3b.
  - Texto de privacidade (seção 6): mensagens e arquivos passam a ter limpeza automática; contatos e conversas seguem sem prazo. `LEGAL_VERSIONS`
    continua `2026-11`.
  - **Migração:** nenhuma migration. Projeto derivado com `MESSAGE_RETENTION_ENABLED=true` (o padrão de `docker/.env.prod.example`) passa a apagar
    mensagens no primeiro ciclo: confira os limites `MESSAGE_RETENTION_*` (ou desligue) antes de atualizar, e use a prévia do `/admin` para ver o efeito.
- **Retenção de mensagens, fase R1 (bloco R de `docs/specs/pre-producao/spec.md`)**: só a base; **nenhuma mensagem é apagada ainda**
  (a limpeza é a R2).
  - Migration `0039_retencao_mensagens`: `message.is_favorite`, `favorited_at` e `favorited_by` (a estrela é da conversa); tabelas
    `retention_policy` (política por organização e tipo de canal: `max_messages`, `retention_days`, `max_favorites`; `NULL` herda, `0` é sem
    limite) e `message_retention_state` (última execução por escopo), ambas só da plataforma (`platformOnlyPolicy()` + `FORCE`); índices
    `message_favorite_idx`, `message_tenant_created_idx` e `message_favorited_by_idx`.
  - Variáveis novas: `MESSAGE_RETENTION_ENABLED` (padrão `false`; **ligada em `docker/.env.prod.example`**),
    `MESSAGE_RETENTION_WHATSAPP_QR_*` e `MESSAGE_RETENTION_WHATSAPP_CLOUD_*` (`MAX_MESSAGES`, `DAYS`, `MAX_FAVORITES`; ausente ou `0` = sem limite),
    `MESSAGE_RETENTION_MIN_AGE_HOURS` (piso, 24 a 8760, padrão 72) e `MESSAGE_RETENTION_BATCH_LIMIT` (padrão 5000). Valor torto derruba a subida.
  - Módulo puro `src/lib/inbox/retention-policy.ts`: precedência (linha da política, depois `.env`, depois sem limite) e piso de idade
    que vale sobre qualquer política; desligada ou sem configuração, nunca apaga.
  - Anonimizar a conta zera `message.favorited_by` (a estrela fica).
  - **Migração:** rodar `npm run db:migrate`. Projeto derivado que usa `docker/.env.prod.example` passa a ter a retenção **ligada** quando a R2
    existir; hoje a variável não tem efeito.
- **Retenção de mensagens, fase R3a: estrela e aviso da conversa esvaziada (bloco R de `docs/specs/pre-producao/spec.md`)**; sem migration e
  **sem código que apague mensagem** (a limpeza é a R2; a tela de retenção do `/admin` é a R3b).
  - `PUT /api/inbox/messages/:id/favorite` e `PUT /api/admin/inbox/messages/:id/favorite` (`{ favorite: boolean }`): liga ou desliga a estrela da
    mensagem, com `inbox:reply` (na plataforma, `platform_owner` e `platform_support`) e a visibilidade por pessoa (fora dela, 404). Idempotente;
    grava e zera `is_favorite`, `favorited_at` e `favorited_by` juntos. Auditada (`inbox.message_favorited` e `inbox.message_unfavorited`, só ids),
    bloqueada em personificação, com aviso em tempo real só com ids. O teto de favoritas não recusa: quem rebaixa é a limpeza.
  - A leitura das mensagens traz `isFavorite`. Na tela do atendimento, o selo de estrela na bolha (a estrela é da conversa) e o botão de marcar e
    desmarcar ao lado do "Responder", só para quem pode responder.
  - Conversa sem mensagem e com `last_message_at` mostra "Mensagens antigas removidas pela política de retenção" (sem coluna nova).
  - **Migração:** nenhuma. A ação `inbox.message_favorited|unfavorited` entra na auditoria; nada a configurar.
- **Pré-produção: senha forte, bloqueio de login e telefone verificado (blocos S, B e fase T1 de
  `docs/specs/pre-producao/spec.md`)**:
  - **Senha forte:** toda senha nova exige 10 a 128 caracteres, com maiúscula, minúscula, número e caractere especial,
    no formulário (com medidor ao vivo) e no servidor, inclusive em chamada direta às rotas do Better Auth. A senha é
    gravada normalizada (sem espaço nas pontas, em NFC) e o login normaliza igual.
  - **Bloqueio de login por tentativas:** depois de `LOGIN_MAX_ATTEMPTS` senhas erradas em
    `LOGIN_ATTEMPT_WINDOW_MINUTES`, o login do e-mail fica bloqueado por `LOGIN_LOCKOUT_MINUTES`, na equipe e no portal.
    `LOGIN_LOCKOUT_SCOPE` escolhe `email` (padrão), `email_ip` ou `off`. O `sign-in/email` passa a aceitar **só JSON**.
  - **Telefone verificado e único (T1):** `customer`, `user` e `portal_user` ganham o estado de verificação do telefone;
    o vínculo automático das conversas só usa telefone confirmado, com o cliente antes do membro; o cliente que troca o
    próprio telefone no portal volta a pendente; a conta da equipe só aceita número que recebe WhatsApp; quem é da equipe
    pode ser também cliente da organização (`customer.user_id`); permissão reservada `phone:confirm`.
  - **Pedido de verificação de telefone (T2a):** tabelas `phone_verification` (um pedido por cadastro e responsável) e
    `phone_tenant_vouch` (liberação de uma organização para um membro). Rotas novas: `/api/me/phone-verification` e
    `/api/portal/me/phone-verification` (estado e confirmação pelo link, só na sessão do próprio cadastro),
    `/api/phone-verifications` (fila do owner, `phone:confirm`) e `/api/admin/phone-verifications` (fila do
    proprietário da plataforma). O que a plataforma confirma vale no sistema inteiro; o que uma organização confirma, à
    mão ou pelo link dela, vale só nela.
  - **Envio do link de verificação (T2b):** job `phone.verify` com a cascata da ordem de `PHONE_VERIFICATION_CHANNELS`
    (Cloud com o modelo de verificação do número, depois QR Code, depois a liberação à mão), sempre pelos números do
    **responsável** do pedido (a plataforma ou a organização; o banco recusa canal de outro escopo). O aviso `failed`
    que chega pelo webhook passa ao próximo número. A plataforma só manda o link sozinha a owners, à equipe dela e a quem
    não é de organização nenhuma (D-12); um link por número; 3 links por hora por cadastro. Rotas novas:
    `POST /api/me/phone-verification/resend`, `POST /api/portal/me/phone-verification/resend` e
    `PUT /api/channels/:id/verification-template` (e a de `/api/admin/channels`, com a URL do botão conferida contra
    `APP_URL`). `GET /api/me/phone-verification` e a do portal dizem a situação por responsável (mantêm `pending`). Página
    `/verificar-telefone` (e `/portal/verificar-telefone`): o botão confirma na sessão do próprio cadastro. A confirmação
    do portal deixa de exigir organização ativa (o lead do autocadastro confirma). E-mails novos:
    `phone-verification-manual` (ao responsável) e `phone-number-claimed` (à conta que perdeu a confirmação). O envio não
    entra na caixa de entrada. As filas ganharam tela na T4 (abaixo); o modelo, ainda não.
  - **Bloqueio com telefone pendente (T3):** com `PHONE_VERIFICATION_REQUIRED=true` (padrão), a conta cujo WhatsApp
    não vale recebe 403 `PHONE_UNVERIFIED` em toda rota privada da equipe, da plataforma e do portal, menos na lista
    fechada do que confirma o número ou sai (`src/api/phone-gate.ts`): ler o estado, reenviar, confirmar, trocar a
    organização em uso, aceitar convite, encerrar a personificação, pedir a exclusão da própria conta (LGPD: pedir,
    ver e desistir, com a senha de sempre) e, no portal, corrigir o número. O membro comum
    passa na organização ativa que o liberou; owner e equipe da plataforma, só com a confirmação da plataforma; o
    portal avalia a ficha de cliente da organização em uso. As leituras de `/api/auth/admin/*` ganham o mesmo portão.
    A área autenticada mostra só "Confirme seu WhatsApp" (situação por responsável, reenviar, trocar de
    organização, sair). Com `false`, a pessoa entra e vê um aviso; `/api/me` e `/api/portal/me` trazem
    `phonePending`. Decisões a confirmar: T3-1 a T3-9 da SPEC.
  - **Migração:** migrations `0034` (tabela `login_throttle`), `0035` (colunas de verificação e `customer.user_id`) e
    `0036` (as duas tabelas da T2a e o `CHECK` que só aceita `whatsapp` e `manual` nas contas; conta com outra forma
    volta a pendente; as fichas de cliente que a `0035` marcou `manual` passam a `team`, para continuarem atraindo as
    conversas do número) e `0037` (envio do link: colunas `channel_id`, `provider_message_id`, `attempts` e
    `manual_notified_at` em `phone_verification`, o modelo de verificação em `channel_whatsapp_cloud` e o gatilho que
    recusa canal de outro escopo no pedido). Variáveis novas, com padrão: `PHONE_VERIFICATION_TTL_MINUTES` (30) e
    `PHONE_VERIFICATION_CHANNELS` (vazio: nenhum envio, como antes). O token do link passou a ter prefixo (`u.` ou
    `c.`): links emitidos antes da `0037` deixam de valer (só havia emissão em teste). Rode o worker, ou
    `JOBS_MODE=inline`, para a fila `phone.verify` andar.
    Demais variáveis novas, todas com padrão: `LOGIN_LOCKOUT_SCOPE`, `LOGIN_MAX_ATTEMPTS`, `LOGIN_ATTEMPT_WINDOW_MINUTES`,
    `LOGIN_LOCKOUT_MINUTES`. Projeto derivado com dados reais: (1) a `0035` marca como **confirmado** (`manual`) todo
    telefone que já existe, inclusive o declarado em autocadastro e os fixos de contas da equipe, para ninguém perder o
    vínculo das conversas; revise os que não forem de confiança; (2) senha antiga com espaço nas pontas deixa de entrar e
    volta pelo "esqueci a senha"; (3) conta da equipe com telefone fixo continua existindo, mas não passa mais no cadastro
    nem na edição pelo `/admin`; (4) integração que fazia login por formulário (`application/x-www-form-urlencoded`)
    precisa enviar JSON; (5) a ordem do vínculo automático mudou: com cliente e membro no mesmo número, a conversa vai
    para o cliente; (6) a conta do portal criada por convite nasce com o telefone pendente, e a ficha de cliente liberada
    à mão pelo owner não atrai conversas sozinha (a equipe vincula no painel).
  - **Telas da liberação à mão (T4, parcial):** fila de pedidos na aba "Telefones" de `/admin/usuarios` (só o
    proprietário) e em `/app/equipe` e `/app/clientes` (`phone:confirm`), com confirmação, o aviso de que a liberação
    à mão não prova que o número é da pessoa e uma mensagem para cada recusa. Seção "Modelo de verificação de
    telefone" em "Gerenciar" do número Cloud (escolher entre os modelos aprovados sincronizados, tirar, sincronizar e
    ver o motivo do 422), em `/app` e `/admin`. A leitura do canal (`GET /api/channels` e `/api/admin/channels`)
    ganhou o campo `verificationTemplate` (`{ name, language }` ou `null`). Nenhuma rota nova, permissão ou
    migration. Texto da tela "Confirme seu WhatsApp" corrigido. **Pendentes:** modelo de verificação na tela do
    canal), troca de telefone e `claim`. Decisões a confirmar: T4-1 a T4-4.
  - **Troca de telefone pelo pedido (bloco T):** o cadastro mantém o número antigo, e a confirmação dele, até o link do
    número novo ser confirmado na sessão do próprio cadastro ou o responsável liberar. Rotas novas:
    `POST`/`DELETE /api/me/phone-change` (só WhatsApp; bloqueadas em personificação; passam pelo bloqueio de telefone),
    `POST`/`DELETE /api/portal/me/phone-change` e `POST`/`DELETE /api/customers/:id/phone-change` (`customer:update`).
    **Mudança de comportamento:** `PATCH /api/customers/:id` e `PATCH /api/portal/me` com outro número deixam de
    gravá-lo e abrem a troca (o do portal devolve `phoneChangePending`; a ficha segue com o antigo); a edição do telefone
    de uma conta em `/admin/usuarios/:id` passa pelo pedido, liberado à mão pelo proprietário na mesma transação; a troca
    do telefone de um cliente pedida pela equipe e liberada pelo owner deixa a ficha `team`, como no cadastro; com o
    telefone pendente, o portal corrige o número pela troca, e `PATCH /api/portal/me` fica bloqueado. A leitura ganhou
    `change` (`GET /api/me/phone-verification` e cada responsável do portal), `phoneChange` (`GET /api/customers/:id`) e
    `purpose` (filas). O reenvio aceita `{ purpose: "change" }`. Decisões a confirmar: TC-1 a TC-10.
  - **Migração da troca:** migration `0038` (`purpose`, `phone`, `requested_by_type` e `requested_by_id` em
    `phone_verification`, índices de pedido aberto por finalidade e uma troca aberta por cadastro). Integração que
    trocava o telefone da ficha pelo `PATCH` precisa confirmar a troca (link na sessão do portal da ficha, ou liberação do
    owner em `/app/clientes`).
  - **Perfil da equipe, API (bloco F, F1):** `PATCH /api/me { name }`; foto de perfil em `POST /api/me/avatar`
    (multipart, PNG, JPEG ou WebP conferidos pelo conteúdo, até `AVATAR_MAX_KB`) e `DELETE /api/me/avatar`, servida
    por `GET /api/avatars/:userId` só para quem divide organização com a pessoa, a equipe da plataforma e a própria
    pessoa. `GET /api/me` traz `user.avatarUrl`. A exportação LGPD da equipe inclui a foto, e a exclusão da conta a
    apaga. Escritas bloqueadas em personificação. A tela veio na F2 (abaixo).
  - **Telas do perfil (F2) e da troca de telefone:** página "Perfil" em `/app/perfil` e `/admin/perfil` (mesmo componente; item
    no menu do usuário): foto com recorte quadrado de 256 px no navegador, nome, e-mail (`ChangeEmailCard`, que saiu de
    `/app/configuracoes`), telefone (troca pelo pedido, com troca pendente, reenvio e cancelamento) e senha (cartão sobre
    `POST /api/auth/change-password`, com o medidor e as outras sessões encerradas); nada editável na personificação. A foto
    aparece no menu do usuário, na lista de membros e em quem atende. A troca de telefone também está na ficha do cliente
    (`/app/clientes/:id`), em `/portal/conta` e em "Confirme seu WhatsApp" (que deixou de mandar falar com a plataforma);
    as filas de liberação marcam a troca de número. Só tela: nenhuma rota, permissão ou migration mudou.
  - **Migração da F1:** sem migration. Variável nova `AVATAR_MAX_KB` (padrão 1024). **`POST /api/auth/update-user` do
    Better Auth foi desligado** (404): integração que trocava nome ou `image` por ali passa a usar `PATCH /api/me` e
    `/api/me/avatar`.
  - **Migração da T4:** nenhuma.
  - **Migração da T3:** nenhuma migration. Variável nova `PHONE_VERIFICATION_REQUIRED`, padrão **`true`**: quem tem o
    telefone pendente deixa de usar o sistema até confirmar. Antes de atualizar um projeto derivado, (1) promova o
    primeiro proprietário com o telefone confirmado (o comando de `tech/08-auth.md` mudou: `phone_verified_at` e
    `phone_verified_via` junto com o papel); (2) configure um número da plataforma para o link (ou libere à mão em
    `/admin`); (3) contas sem telefone (anteriores ao A1) ficam na tela de confirmação até o proprietário cadastrar o
    número. Para manter o comportamento anterior, defina `PHONE_VERIFICATION_REQUIRED=false`. Os testes de banco
    rodam com `false` (`vitest.db.config.ts`), menos `tests/db/phone-gate.test.ts`.

- **Exclusões (bloco E de `docs/specs/pre-producao/spec.md`)**: remover um membro da equipe apaga a **ficha de cliente
  ligada à própria pessoa** naquela organização, e excluir a conta apaga as fichas ligadas em todas (D-11), com as
  conversas, as mensagens e os arquivos do número **confirmado** da pessoa; os outros contatos ligados à ficha só
  perdem o vínculo, e nenhuma outra ficha, contato ou conversa é tocada. Nova rota `DELETE
  /api/customers/:id/team-link` desfaz a ligação (a ficha fica, `customer:update`, auditada, fora da
  personificação) e a ficha ganha o cartão "Também é da equipe". `GET /api/customers/:id` devolve
  `conversationCount`; `GET /api/team` (`customerRecord`, só a quem remove membros), `GET /api/me/deletion` e
  `GET /api/admin/users/:id` (`customerRecords`) alimentam os avisos. Os diálogos de excluir cliente, remover
  membro, excluir a conta e excluir o usuário no `/admin` dizem o que será apagado, com a contagem de conversas, e o
  cartão de exclusão da organização lista os números de WhatsApp ainda cadastrados e pede a remoção antes (o pedido
  não é bloqueado).
- **Texto legal com o WhatsApp (bloco L de `docs/specs/pre-producao/spec.md`)**: `/legal/privacidade` e `/legal/termos`
  passam a citar o telefone, o atendimento por WhatsApp (dados, operadores Meta e servidor Evolution, retenção, a
  confirmação do telefone por link, o que cada exclusão apaga), a responsabilidade do owner pelos números e pelas
  políticas da Meta, o canal por QR Code como conexão não oficial e a remoção dos números antes de excluir a
  organização. Revisão jurídica ainda pendente (os textos são modelos).
- **Caixa de entrada, fase C7 (LGPD e fechamento)**: excluir um cliente (`DELETE /api/customers/:id`) ou anonimizar a
  pessoa do portal apaga os contatos de WhatsApp vinculados a ele, com conversas, mensagens, arquivos e objetos do
  armazenamento; excluir a organização apaga toda a caixa de entrada do tenant e os avisos de canal (`channel_event`, com a
  mídia `inbound/` que citam); anonimizar a pessoa da equipe deixa as mensagens e anexos que ela enviou sem autor e desfaz os
  vínculos de contato dela (sem apagar conversa). A exportação de dados do portal ganha `conversas-whatsapp.json` (as
  conversas com os cadastros da pessoa; anexos por nome, tipo e tamanho; sem quem atendeu; até 20.000 mensagens); a da
  equipe não traz conversas (o vínculo com `user` vem de telefone declarado, sem verificação). Editar um papel personalizado tirando `inbox:reply` passa a devolver à fila as conversas de quem o
  tem. Skill `ctx-inbox`. **Migração:** nenhuma migration. Variável nova opcional `CHANNEL_EVENT_RETENTION_DAYS` (padrão
  30, o prazo que já valia). Projeto derivado com dados reais: excluir cliente agora apaga as conversas dele (avise a
  equipe); os canais de uma organização excluída continuam no banco e no provedor (apague os números antes).

- **Caixa de entrada, fase C6 (atendimento da plataforma)**: `/admin/atendimento` e `/api/admin/inbox/*` dão à plataforma a
  mesma caixa do tenant, **sem fila nem dono** (só a lista) e **sem acesso a clientes dos owners**: a plataforma fala com
  `user` (vínculo pelo telefone, e manual pela busca de usuários), `customerId` é recusado (400) e nenhuma consulta alcança
  `customer` de tenant (o cliente é do owner, controlador). Leitura para qualquer papel de plataforma; enviar (texto, anexo,
  modelo, citação), mudar a situação, iniciar conversa (por usuário ou telefone), vincular e renomear o contato para
  `platform_owner` **e `platform_support`** (única escrita do suporte em `/admin`; canal, etiqueta e campo seguem só do
  proprietário; a sessão personificada não passa). SSE próprio em `GET /api/admin/inbox/events`, ponto de não lidas no menu
  "Atendimento", painel com o usuário e as organizações dele (etiquetas e campos da plataforma, só leitura) e "Conversar" na
  lista de usuários. `GET /api/admin/users` ganha `phoneKind`. **Migração:** nenhuma migration nem variável nova.

- **Caixa de entrada, fase C5 (mídia de saída, modelos e resposta citada)**: o atendente anexa imagem, vídeo,
  áudio, PDF ou documento do Office (até 16 MB, tipo conferido pelo **conteúdo**, legenda, prévia), envia um
  **modelo de mensagem aprovado** do WABA do canal com as variáveis conferidas (a única forma de falar com a
  janela de 24 horas encerrada) e **cita** uma mensagem ao responder (texto e anexo). A Cloud API recebe o arquivo
  por `uploadMedia`; a Evolution baixa um endereço assinado de 5 minutos em `GET /api/inbox/media-out/:token`
  (a única rota do atendimento sem sessão: HMAC com `BETTER_AUTH_SECRET`, um arquivo, 5 minutos, só anexo enviado
  pela equipe). Reenviar vale para texto, anexo (reaproveita o arquivo) e modelo; o eco do aparelho de um anexo
  enviado por aqui deixa de sobrar arquivo. "Salvar como cliente" ganha o campo de telefone (o cadastro pode
  recusar o número do WhatsApp). Rota nova `GET /api/inbox/conversations/:id/templates`. **Migração:** nenhuma
  migration. O servidor Evolution precisa alcançar `EVOLUTION_WEBHOOK_PUBLIC_URL` (padrão `APP_URL`) também para
  baixar o anexo. O provedor ganha `SendMedia.content` e `sendChannelTemplate`; módulo de canal próprio deve
  aceitar `content` (ou ignorá-lo e usar `url`).

- **Caixa de entrada, fase C4 (tempo real)**: toda escrita de conversa e mensagem avisa por `pg_notify`
  no `COMMIT` (só ids), cada processo web escuta numa conexão `LISTEN` e `GET /api/inbox/events` (SSE)
  entrega a cada pessoa só os avisos das conversas que ela vê (a fila e as próprias; quem supervisiona,
  todas), inclusive quando a ingestão roda no `--worker`. A tela do atendimento e o ponto de não lidas do
  menu passam a se atualizar pelos eventos; sem SSE, voltam ao polling de 20 s com o aviso "Atualização em
  tempo real indisponível". Atribuição feita por outra pessoa vira aviso na tela. **Migração:** nenhuma
  migration. Variável nova opcional `REALTIME_DATABASE_URL` (padrão `DATABASE_URL`): se a `DATABASE_URL`
  passa por pooler em modo transaction, aponte esta para a conexão direta (ou pooler em modo sessão). Atrás
  de proxy, o SSE não pode ter buffer nem compressão: o `docker/caddy/Caddyfile` tira `/api/inbox/events`
  do `encode` (copie a linha `@compressible` se o seu Caddyfile for próprio).

- **Caixa de entrada, fase C2** (API do atendimento): `/api/inbox/*` com a visibilidade por pessoa em
  toda consulta (o membro vê a fila e as próprias; quem supervisiona vê todas; fora disso, 404), lista
  e mensagens paginadas por cursor, assumir (dois cliques ao mesmo tempo: um assume, o outro recebe
  409 `ALREADY_ASSIGNED`), transferir, devolver, encerrar, reabrir, marcar como lida, não lidas, mídia
  recebida servida pelo tipo do conteúdo, envio de texto (janela de 24 h conferida no servidor,
  `clientId` idempotente, recusa do provedor vira mensagem `failed`), reenvio, varredura
  `inbox.sweep`, vínculo do contato, "salvar como cliente" e iniciar conversa. Permissão nova `inbox`
  (`read`, `reply`, `assign`, `supervise`); owner e admin têm as quatro, member `read` e `reply`.
  Membro removido (ou com papel sem atendimento) tem as conversas devolvidas à fila. **Migração:** sem
  migration; papéis personalizados não ganham `inbox:*` sozinhos (o owner edita o papel). A fila
  `inbox.sweep` é criada na subida dos workers.

- **Caixa de entrada, fase C3 (tela do atendimento do tenant)**: `/app/atendimento` e
  `/app/atendimento/:conversationId` (lista com Fila, Minhas e Todas, filtros e busca; conversa com envio de
  texto, estados de entrega, reenvio e mídia recebida; painel do contato com "Salvar como cliente", vínculo,
  etiquetas e campos; "Nova conversa"), item "Atendimento" no menu com ponto de não lidas e "Conversar" no
  cliente e na equipe. Atualiza por polling de 20 s (o tempo real é a C4). `GET /api/team` passa a trazer
  `phoneKind` por membro (tipo do telefone, nunca o número). **Migração:** nenhuma.

- **Caixa de entrada, fase C1** (`docs/specs/caixa-de-entrada/spec.md`): tabelas `chat_contact`,
  `chat_contact_identity`, `conversation` e `message` (tenant e plataforma, `scopedPolicy()`), e a
  ingestão das mensagens e dos status de WhatsApp recebidos pelos canais: contato por telefone (com e
  sem o 9º dígito), vínculo automático com membro ou cliente só quando há um só, conversa encerrada
  que volta à fila sem dono, mensagem enviada pelo celular (canal por QR Code) e o job `inbox.media`,
  que baixa a mídia da Cloud API e confere o tipo pelo conteúdo. Ainda sem API nem tela (C2 e C3).
  **Migração:** `npm run db:migrate` (`0032` e `0033`); `file.tenant_id` passa a anulável com
  `scopedPolicy()`, e quem lia `file` fora de `withTenant` precisa filtrar o escopo. Quem desligava a
  caixa de entrada nos testes com `setInboxHandlers({})` segue igual; `undefined` agora liga a
  ingestão real.

- **WhatsApp Cloud (fase B2 de `docs/specs/whatsapp-canais/spec.md`)**: webhook por canal em
  `/api/webhooks/whatsapp/cloud/:key` (`GET` de verificação e `POST` assinado com o segredo do
  aplicativo daquele canal), rotas `POST /api/channels/whatsapp-cloud`, `PATCH /api/channels/:id`,
  `/:id/webhook`, `/:id/webhook/rotate`, `/:id/test`, `/:id/templates` e `/:id/templates/sync`, e a
  tela `/app/configuracoes/canais` com "Conectar número". Liga-se com `whatsapp_cloud` em
  `CHANNEL_PROVIDERS`; sem migration nova. Módulos de canal passam a declarar webhook, rotas e
  edição em `ChannelModule`. Falta o smoke com conta de teste da Meta.
- **Canais da plataforma** (`docs/specs/whatsapp-canais/spec.md`, fase B4): a plataforma passa a ter
  os próprios números de WhatsApp em `/admin/configuracoes/canais`, pelas mesmas rotas do tenant sob
  `/api/admin/channels/*` (`Scope = platform`). O suporte lê; só o proprietário conecta, altera e
  remove. Não há limite de plano, e o teto do servidor Evolution continua valendo. A tela mostra o
  nome das variáveis que faltam no servidor. Sem migration nova. **Para projetos derivados:** as
  rotas de QR Code saíram de `src/api/channels.ts` para `providers/whatsapp_qr/routes.ts`, e
  `ChannelManager` passou a exigir a prop `canManage`.
- **Avisos de canal no admin** (`docs/specs/whatsapp-canais/spec.md`, fase B4, parte): aba "Canais"
  em `/admin/webhooks` com os eventos de WhatsApp que falharam, de todas as organizações e da
  plataforma, e "Reprocessar" para o proprietário (`GET /api/admin/channel-events`,
  `POST /api/admin/channel-events/:id/reprocess`). A listagem nunca traz o conteúdo do aviso.
- **Cobrança manual como padrão** (`docs/specs/cobranca-manual/spec.md`): sem módulo de pagamento, o
  proprietário registra em `/admin/tenants/:id` quem pagou e quem não pagou
  (`POST /api/admin/subscriptions/:id/manual-payment` e `.../manual-unpaid`). Preço manual em
  `plan_price` (`provider = manual`), fatura manual em `invoice`, vencimento no job
  `billing.period_end` e carência no `billing.dunning`, com auditoria.
- **Limite de organizações por dono** no plano (`limits.organizations`), editável em
  `/admin/planos/:id` e conferido em `POST /api/tenant` (403 `PLAN_LIMIT_REACHED`). Trial, vencida e
  sem assinatura valem 1.
- **`EMAIL_VERIFICATION_REQUIRED`**: liga a verificação de e-mail. O padrão é desligada: o cadastro
  entra direto.
- Seed com preços manuais, limite de organizações e três tenants na cobrança manual (em dia, em
  atraso e vencido).
- **Canal de WhatsApp por QR Code (Evolution Go), servidor e diálogo** (`docs/specs/whatsapp-canais/spec.md`,
  fase B3; módulo opcional `whatsapp_qr` em `CHANNEL_PROVIDERS`): webhook
  `POST /api/webhooks/whatsapp/evolution/:secret` (cadeia de verificação, 401 sem detalhe, 25 MB),
  mídia de entrada gravada no `StorageProvider` sob `inbound/` (base64, ou `mediaUrl` só de
  `EVOLUTION_MEDIA_ORIGINS`), rotas `POST /api/channels/whatsapp-qr`, `/:id/qr`, `/:id/pair`,
  `GET /:id/status`, `/:id/disconnect`, `/logout`, `/reconnect` e `PATCH /:id/advanced-settings`,
  teto do servidor antes do limite do plano, readoção do canal antigo quando o mesmo número
  reconecta e o componente `QrChannelDialog`. Fixtures ainda simuladas: falta o smoke com o servidor
  real. A página da lista de canais chega com a fase B2.
- **Telefone obrigatório em todo cadastro de pessoa** (`docs/specs/crm-cadastro/spec.md`, fase A1):
  conta de equipe e do portal, perfil, `/admin` e cliente. Validação no Brasil (DDD, 9º dígito, fixo e
  celular antigo com aviso) e em E.164 para outros países, campo `PhoneField` com máscara e seletor de
  país, colunas `phone_normalized` e `phone_key` com `CHECK` no banco e telefone **único por tenant**
  no cliente (409 `PHONE_IN_USE`). O e-mail do cliente passa a ser opcional (sem e-mail, sem convite
  nem conta acessível).
- **Etiquetas do cliente** (`docs/specs/crm-cadastro/spec.md`, fase A2): catálogo por tenant com
  cor (`#rrggbb`), nome único sem diferenciar maiúsculas, até 100 por organização e 20 por cliente.
  Tela em `/app/configuracoes/etiquetas`, seletor no cliente, filtro e chips em `/app/clientes`,
  permissão `tag:manage` (owner e admin; colaborador aplica). A coluna de texto `customer.tags`
  sai, sem migração de dados (projeto novo).
- **Campos adicionais do cliente** (`docs/specs/crm-cadastro/spec.md`, fase A3): definições por tenant
  (`custom_field`) com seis tipos (texto, número, data, sim ou não, lista e lista múltipla), `key`
  estável, ordem, obrigatório e arquivar; valores em `customer.custom_fields` (jsonb por id do campo,
  mesclado por chave no `PATCH`). Até 12 campos ativos e 50 opções; excluir pede a `key` e limpa o
  valor dos clientes. Tela em `/app/configuracoes/campos`, seção no formulário e no detalhe do cliente,
  permissão `custom_field:manage` (owner e admin; colaborador preenche), exportação e anonimização LGPD.
  O portal não vê campos adicionais. Migrations `0027` e `0028`.
- **Etiquetas e campos da plataforma sobre as organizações** (`docs/specs/crm-cadastro/spec.md`, fase A4):
  `organization_tag` e `organization_profile` (sem `tenant_id`, `platformOnlyPolicy()`), catálogo em
  `/admin/configuracoes/etiquetas` e `/campos` (`/api/admin/crm/*`), anotação por organização
  (`PUT /api/admin/tenants/:id/profile`), filtro `?tags=` e chips em `/admin/tenants` e cartão "Etiquetas e
  campos" no detalhe. Escrita só do `platform_owner`; o suporte lê. O owner e a equipe do tenant nunca veem a
  anotação (nem na exportação LGPD, que não a inclui; a anonimização da organização a apaga). Auditoria
  `admin.tag_*`, `admin.custom_field_*` e `admin.tenant_profile_updated`, sem `tenant_id`. Migrations
  `0029` a `0031` (a `0031` passa o `audit_log` a `scopedPolicy()`).

### Alterado

- O cadastro nunca abre sessão (`autoSignIn: false`) e devolve `{ ok: true, verifyEmail }`.
- `GET /api/me/invitations` só lista convites com o e-mail verificado.
- Do gratuito para um plano pago, a troca de plano no `/admin` vence a cobrança na hora; trocar de
  plano anula as faturas manuais em aberto.
- O teto fixo de 3 organizações por usuário (`MAX_TENANTS_PER_USER`) sai: vale o do plano.

- **Node 24.19 ou superior** em `engines`, `Dockerfile` e CI, piso do `react-router-hono-server` 4.
- `.nvmrc` com a versão do Node (lida pelo CI via `node-version-file`) e `engine-strict=true` no
  `.npmrc`: `npm install` em Node antigo falha com `EBADENGINE` em vez de quebrar no dev server.
- **React Router 8**, `react-router-hono-server` 4, `@hono/node-server` 2, Vite 8 (Rolldown), React 19.3,
  TypeScript 7, postgres.js 4, dotenv 18 e `@hookform/resolvers` 7. `@types/node` fica no major do
  runtime (24), e o Dependabot deixa de propor majors dele.

### Removido

- `@vitejs/plugin-react`, que nada importava: o plugin do React Router já cuida do Fast Refresh.

### Segurança

- `npm audit` cai de 9 para 4 alertas moderados. Saem os de `serveStatic` e da cadeia do
  `react-router-hono-server`. Sobram os de `drizzle-kit`, sem efeito em produção
  (`docs/context/tech/16-bugs-riscos.md`, RISK-004).

### Migração

Cobrança manual e verificação opcional:

1. `npm run db:migrate` aplica `0020_cobranca_manual` (só colunas novas e nulas em `invoice`).
2. **A verificação de e-mail passa a ser desligada por padrão.** Para manter o comportamento antigo,
   ponha `EMAIL_VERIFICATION_REQUIRED=true` no `.env.local` e no `docker/.env.prod`.
3. Planos sem `limits.organizations` valem 1 organização por dono, como trial e vencida. Defina o
   valor em `/admin/planos/:id` (o seed preenche os planos dele).
4. Cadastre um preço `Manual` nos planos pagos para registrar pagamentos sem provedor.

Telefone obrigatório (migration `0024_telefone_email_opcional`):

1. A migration **aborta** se houver conta ou cliente já cadastrado (não há backfill de telefone). Em
   projeto novo, nada a fazer; em base de desenvolvimento, recrie o banco e rode `db:migrate` e
   `db:seed`. Em base com dados, preencha o telefone antes (decisão do projeto derivado).
2. `POST /api/auth/sign-up/email`, `/api/portal/auth-ext/sign-up` e `POST /api/customers` passam a
   exigir `phone`; o seed já traz telefone em todas as contas e clientes.
3. `customer.tags` (texto) foi removido (`0025_etiquetas`); `POST` e `PATCH /api/customers` trocam
   `tags: string[]` por `tagIds: uuid[]`.

Node e dependências (sem migration nem variável nova). Para projetos derivados:

1. **Node:** instale o Node 24.19+ antes de tudo, na máquina, no CI e em imagens próprias. Apague
   `node_modules` e rode `npm ci`.
2. **Load context:** `getLoadContext` passa a devolver um `RouterContextProvider`. Troque
   `declare module "react-router" { interface AppLoadContext }` por `createContext` do `react-router`
   e `context.chave` por `context.get(meuContexto)`. Veja `src/lib/csp-nonce.ts`.
3. **`meta`:** troque `({ data })` por `({ loaderData })`, também nos itens de `matches`.
4. **tsconfig:** remova `baseUrl`, que o TypeScript 7 recusa. `paths` continua igual. Código que
   usa a API do compilador (`import ts from "typescript"`) não funciona no pacote 7.
5. **SQL cru com postgres.js:** o servidor agora decide o tipo dos parâmetros. Um `Date` sem cast
   pode virar erro (`${data}::timestamptz` resolve) e o `PGSSLMODE` do ambiente passa a valer. Se
   você criou colunas `timestamp` sem fuso e escreve fora do Drizzle, leia o guia de atualização
   do postgres.js. `sql.array()` não existe mais.
6. **`overrides`:** mantenha o bloco do `package.json`; sem ele, voltam os alertas corrigidos.

## [0.1.0] - 2026-11-07

Primeira versão pública. O antigo Bizu Starter virou o **Bizu SaaS**, seguindo a spec
`docs/specs/saas-foundation/` (fases 0 a 11; a fase 7, módulo Asaas, ficou para depois).

### Adicionado

- **Plataforma:** React Router v7 (Framework Mode, SSR) e Hono em processo único, Drizzle sobre
  Postgres com dois papéis (`bizu_owner` para migrations, `bizu_app` no runtime, sem `BYPASSRLS`),
  variáveis validadas com Zod em `src/lib/env.ts`, logs JSON com `request_id` (pino).
- **Quatro níveis de acesso:** proprietário da plataforma (`/admin`), owner e colaboradores do
  tenant (`/app`) e clientes/leads (`/portal`), com Better Auth em duas instâncias (`auth` e
  `portalAuth`), verificação de e-mail de uso único, recuperação de senha, troca de e-mail e magic
  link no portal.
- **Multi-tenant e RBAC:** organizações com onboarding, equipe, convites, papéis personalizados,
  `requireTenant`, `requirePermission`, Row Level Security forçado com `withTenant` e `audit_log`.
- **Planos e trial:** planos, preços, trial configurável (inclusive gratuito), limites e features por
  plano, estados `read_only` e `locked`, job `billing.trial`, `/precos` público.
- **Cobrança em módulos:** `PaymentProvider` com registro por `PAYMENT_PROVIDERS` (vazio por
  padrão: só planos gratuitos e trial), máquina de estados, checkout, faturas, caixa de entrada de
  webhooks, dunning e reconciliação, e o módulo Stripe.
- **Portal do cliente:** `/app/clientes` com limite do plano, acesso por magic link ou senha, escolha
  de tenant para quem é cliente de mais de um.
- **Segurança:** 2FA (obrigatório para a conta de plataforma em produção), personificação com
  consentimento e auditoria dupla, CSRF, CSP com nonce (começa em report-only), rate limit em
  Postgres, credenciais de provedores cifradas (AES-256-GCM) com rotação de chave.
- **LGPD e arquivos:** registro de consentimento com re-aceite por versão, `/legal/termos` e
  `/legal/privacidade`, exportação dos dados em zip, exclusão de conta, de cliente e de organização
  com 30 dias de carência e anonimização, retenção (`maintenance.prune`), módulo de arquivos
  (`StorageProvider` `local` e `s3`).
- **E-mail e jobs:** fila `email.send` com retry e supressão, provedores `smtp`, `resend` e `memory`,
  14 templates, pg-boss no schema `pgboss` (`JOBS_MODE=inline|worker|off`), `/api/health` e
  `/api/ready`, Sentry opcional.
- **Operação:** `docker/compose.prod.yml` (app, worker, migrate, Postgres, Caddy com TLS e backup
  cifrado com `age`), `docker/.env.prod.example`, `npm run db:seed`, `npm run check:module-removal`.
- **Repositório público:** README em formato de tutorial, `CONTRIBUTING.md`, `SECURITY.md`,
  Dependabot, modelos de issue e de PR, `CODEOWNERS`, guia de atualização do template.

### Alterado

- `/dashboard` passou a `/app`. O projeto agora se chama `bizu-saas` (`package.json`) e os textos
  "Bizu Starter" foram trocados por "Bizu SaaS".
- `docker/postgres/init.sql` aceita as senhas dos papéis por variáveis do `psql` (padrão de
  desenvolvimento intacto) e cria o `bizu_backup` quando recebe `bizu_backup_password`.
- O estágio `build` do `Dockerfile` passou a levar `drizzle/` (antes excluído pelo
  `.dockerignore`), para o serviço `migrate` do compose de produção.

### Segurança

- Em produção, a subida é recusada com `BETTER_AUTH_SECRET`, `CREDENTIALS_ENCRYPTION_KEY` ou
  `AUDIT_SALT` iguais aos exemplos, com `RATE_LIMIT_STORE=memory` ou com `EMAIL_PROVIDER=memory`.
- Nenhum token (verificação, reset, convite, magic link) é consumido em GET, e as respostas de
  cadastro, reenvio e reset não revelam se um e-mail existe.

### Migração

Esta é a primeira versão com migrations numeradas do SaaS. Para quem vinha do Bizu Starter ou de um
fork anterior:

1. **Banco:** crie os papéis com `docker/postgres/init.sql` (como superusuário) e rode
   `npm run db:migrate`, que aplica o journal inteiro (`0000` a `0018`), e depois
   `npm run jobs:install`. As migrations não criam papéis.
2. **Volume antigo do Starter:** o banco antigo se chamava `portal`. Em desenvolvimento, apague o
   volume (`docker compose down -v`); em produção, migre os dados à mão: o schema mudou por completo.
3. **Variáveis novas:** compare seu `.env` com `.env.example`. Passam a ser obrigatórias
   `DIRECT_URL`, `BETTER_AUTH_SECRET`, `CREDENTIALS_ENCRYPTION_KEY` (32 bytes em base64) e
   `AUDIT_SALT`. Em produção também `RATE_LIMIT_STORE=postgres` e `TRUSTED_PROXY_HOPS=1` atrás de
   um proxy. Um `.env.local` antigo com `CREDENTIALS_ENCRYPTION_KEY` que não seja base64 de 32 bytes
   derruba a subida.
4. **Rotas:** `/dashboard` virou `/app`; ajuste links e favoritos.
5. **Antes de ir ao ar:** preencha o controlador em `src/lib/legal/termos.md` e `privacidade.md`,
   informe o e-mail do encarregado em `/admin/configuracoes`, ative o 2FA da conta do proprietário
   e passe `CSP_REPORT_ONLY` para `false` depois de validar.
6. **Compose:** em produção, use `docker/compose.prod.yml`; as migrations rodam no serviço `migrate`,
   nunca no start do app.

[Não lançado]: https://github.com/brunopelatieri/bizu-saas/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/brunopelatieri/bizu-saas/releases/tag/v0.1.0
