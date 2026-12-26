# Status do projeto

- **Escopo:** O que está pronto hoje, por fase da spec, e pendências técnicas conhecidas.
- **Specs relacionadas:** `docs/specs/saas-foundation/spec-plano.md` (fases)
- **Paths do código:** `src/lib/content/posts.ts`, `src/root.tsx`, `src/lib/env.ts`, `src/lib/auth/`, `src/lib/billing/`, `src/lib/payments/`
- **Histórico:** `status-historico.md` tem o relato de cada fase e os desvios de spec. Aqui fica só
  o estado: ao fechar uma fase, a linha dela volta a ser curta e o detalhe desce para lá.

## Fases da spec saas-foundation

| Fase | Entrega | Estado |
|---|---|---|
| 0 | Reposicionamento: textos, docs, rules, `/dashboard` → `/app`, stubs removidos | concluída |
| 1 | Infra local: papéis do Postgres, Mailpit, `.env.example`, `env.ts`, CI com Postgres, `test:db`, seams de e-mail | concluída |
| 2 | Auth núcleo: Better Auth, cadastro, verificação de uso único, reset, troca de e-mail, `requireAuth` por sessão, papéis de plataforma | concluída |
| 3 | E-mail transacional completo (fila, Resend, supressão, templates) e jobs (pg-boss) | concluída |
| 4 | Tenant, equipe, RBAC, RLS e `audit_log` | concluída |
| 5 | Admin e planos: `/admin`, planos, trial, limites, `read_only`, job `billing.trial`, `/precos`, seed | concluída |
| 6 | Billing núcleo + Stripe | concluída; falta o checklist em sandbox real do Stripe |
| 7 | Módulo Asaas | adiada: os provedores de pagamento seguem desligados (`PAYMENT_PROVIDERS` vazio) por decisão do usuário, e a fase 8 não depende dela |
| 8 | Portal do cliente | concluída |
| 9 | 2FA, personificação e segurança | concluída; `CSP_REPORT_ONLY` segue em `true` até validar em produção |
| 10 | LGPD, arquivos e observabilidade | concluída; falta preencher controlador e encarregado nos textos legais (`docs/context/lgpd.md`) |
| 11 | Repositório público e README final | concluída; falta o teste de onboarding com pessoa externa (checklist em `CONTRIBUTING.md`) |

## Programas em planejamento

### Pré-produção: em implementação

`docs/specs/pre-producao/spec.md`, aprovada em 2026-11-11: telefone verificado, perfil, retenção,
texto legal, senha forte, bloqueio de login, importação de clientes, atendimento e planos.

- **Feito:** blocos S, B, F, E, L e R; T1 a T3 do bloco T; Q1; I1 a I3; X1 a X3.
- **T4 parcial:** faltam o filtro por tipo na fila da organização e a leitura da fila pelo suporte.
- **Falta:** Q2 (tela "Plano e uso"), Q3 (exceção de limite por conta), Q4 (opcional, `hasFeature`)
  e X4 (opcional, filtro de clientes por canal).
- **Portão:** os blocos S, B, T, F, E, L e R seguram o deploy.
- **Depende do proprietário:**
  - confirmar as decisões, descritas na SPEC em "Decisões" e em "o que foi feito" de cada fase:
    T3-1 a T3-9, T4-1 a T4-4, TC-1 a TC-10 (troca de telefone), TL-2 a TL-6 (ficha da equipe),
    CL-2, CL-4 a CL-6, CL-8 a CL-12 e CL-14 (`claim`), E-1 a E-6, F1-1 a F1-5, F2-1 a F2-8,
    R1-1 a R1-10, R2-1 a R2-10, R3a-1 a R3a-5, R3b-1 a R3b-7, Q1-1 a Q1-5, I1-1 a I1-7,
    I2-1 a I2-10, I3-1 a I3-8, X1-1 a X1-6, X2-1 a X2-14 e X3-1 a X3-7;
  - revisão jurídica do texto de privacidade;
  - roteiro manual com número real (T4, que também encerra a T2) e roteiro da retenção ligada em banco de teste (R3b).
- **Atenção:** com `MESSAGE_RETENTION_ENABLED=true` a limpeza apaga mensagem (desligada por padrão;
  ligada em `docker/.env.prod.example`). `PHONE_VERIFICATION_REQUIRED` vem `true`.

### WhatsApp CRM: implementado, faltam os testes reais

`docs/specs/whatsapp-crm/plano.md`, PRDs e SPECs aprovados em 2026-11-09.

- **Feito:** F0 (escopo de plataforma); `crm-cadastro` A1 a A4; `whatsapp-canais` B1 a B4 (Cloud API
  e QR Code pela Evolution Go, da organização e da plataforma); `caixa-de-entrada` C1 a C7.
- **Falta:** smoke com conta de teste da Meta e com servidor Evolution real (QR, código, desconectar
  no celular), com número da organização e da plataforma; medição B0 (as fixtures de
  `tests/fixtures/channels/` são simuladas).
- **Depende do proprietário:** o prazo de retenção de conversas encerradas (`lgpd.md`).

### Programa de IA, item 1: servidor MCP (M0 a M5 e M7 feitas)

`docs/specs/mcp/`, PRD e SPEC aprovados em 2026-12-24: `/api/mcp` para Claude, ChatGPT e Grok, por
OAuth 2.1, em módulo opcional e desligado.

- **Feito:** fase M0 (`better-auth` 1.7.32); mudanças A1 a A8 e os quatro ajustes que vieram com
  elas, aceitos em 2026-12-25 e na spec. **Claude real provado** em 2026-12-25: conexão por CIMD,
  renovação e revogação (`m0-inventario.md`, "Resultado no Claude").
- **M1a feita** (`tech/31-mcp.md`, migration `*_mcp_autorizacao`): provedor OAuth só na instância `auth`,
  conexão, principal, revogação, limite e `/api/mcp` com `contexto_da_conexao`. A rota do aceite veio da M1b.
- **M1b feita:** telas de aceite, de conexões e do admin, rotas de gestão, e-mail, `audit_log.via`,
  privacidade (`LEGAL_VERSIONS` `2027-01`) e o guia `docs/guides/mcp-conexao.md`.
- **Depende do proprietário (M1b):** testar com o Claude e o ChatGPT reais; revogar e desligar em
  organização `read_only` (hoje recusados); o suporte pode revogar conexão? (hoje não).
- **Sem prova, por decisão do proprietário:** ChatGPT e Grok reais (linhas 4, 5 e 16; a 5 fecha a
  P6). A M1a os fez só com clientes simulados; se um falhar, a autenticação não é afrouxada
  sem decisão dele. O branch local `proto/m0` fica até esses testes.
- **M2 feita** (`tech/37-ferramentas.md`, migration `*_nucleo_ferramentas`): núcleo de ferramentas, `tool_call`, as seis
  consultas do `basico` no `/api/mcp` e a "Atividade", na tela da M1b.
- **M7 feita** (`tech/31-mcp.md`, "Conexão da plataforma"; sem migration): o proprietário consulta o `/admin` por um assistente,
  com seis ferramentas, 2FA sempre e interruptor desligado por padrão. **Sem prova:** o passo 5b, com o aplicativo real.
- **Depende do proprietário (M7):** papel perdido e 2FA desligado recusam sem revogar (basta?); o uso de clientes não sai.
- **M3 e M4 feitas** (`tech/37-ferramentas.md`, sem migration): consultas de `clientes`, `organizacao` e `atendimento`; clientes e
  atendimento, atrás do interruptor de dados pessoais. O proprietário aceitou a M4 como está (2026-12-26).
- **M5 feita** (`tech/37-ferramentas.md`, migration `*_confirmacao_ferramentas`): onze ferramentas de escrita (quatro de `clientes`, sete de
  `atendimento`), confirmação por código (`tool_confirmation`), limite de escritas e o guia final. No chat nada muda até a AC4.
- **Depende do proprietário (M5):** rodar o roteiro manual do guia no Claude, no ChatGPT e no Grok; o termo da conexão não fala de edição
  (redação proposta na entrega da M5); quem já tinha marcado "Criar e editar" ganha as ferramentas sem novo aceite.
- **Próxima:** M6 (exclusão com aprovação na tela).
- **Fases:** M1 a M8 em `spec-plano.md`; a primeira versão é M0 a M7.

### Item 2: assistente de chat nativo (conversa em `/app` com ferramentas de consulta)

`docs/specs/assistant-chat/`, PRD e SPEC aprovados em 2026-12-24: chat em `/app`, `/admin` e
`/portal` sobre o AI SDK 7, com camada de modelo em `src/lib/ai/`, em módulo opcional e desligado.

- **Feito:** revisão de segurança do desenho (PC9 a PC11); fase AC0, com turno real em Anthropic,
  OpenAI, Google e OpenRouter (QC2: o padrão é o modelo mais barato); fase AC1, a camada de modelo
  (`tech/33-ia-modelos.md`), com `/admin/ia` e migration `0041`; fase AC2, a conversa em `/app`
  (`tech/34-assistente-chat.md`), com termo, aviso, configuração, LGPD e migration `0042`; fase AC7, a
  chave própria da organização (`tech/33-ia-modelos.md`), migration `0045`; fase AC9, anexos (imagem e
  PDF), sem migration; fase AC3, as ferramentas de consulta no chat, com o teto por área,
  a "Atividade" e as "Fontes", sem migration; fase AC6, o assistente do `/admin`, sem migration.
- **AC6:** antes de ligar em produção, revisão jurídica do termo da plataforma.
- **Depende do proprietário:**
  - QC1, nome na interface (recomendado: o chat é "Assistente" e a tela do MCP passa de
    "Assistentes" a "Aplicativos de IA");
  - QC3, mensagens por plano (o seed traz a proposta: 100, 1.000 e 5.000, em `SEED_AI_MESSAGES`).
- **QC4 respondida (2026-12-26):** a equipe não lê as conversas do portal na primeira versão. A AC8 está liberada.
- **Meta de 3 segundos** (medida na AC2, `docs/guides/assistente-ia.md`): primeiro texto em 0,8 s na mediana;
  passa de 3 s quando o modelo raciocina.
- **Em aberto:** o turno real na xAI direta, adiado pelo proprietário; com o chat desligado pelo owner, a
  pessoa não abre nem apaga as próprias conversas (a poda e a exclusão da conta seguem).
- **Fases:** faltam AC4, AC5 e AC8 (primeira versão: AC0 a AC8); a AC4 já pode começar (M5 do MCP feita).

### Item 3: agentes, base de conhecimento e ajuste por exemplos (AG1, AG2 e KB1 a KB3 feitas)

`docs/specs/agentes/`, PRD e SPEC aprovados em 2026-12-24: módulos `agents`, `knowledge` e
`agent_tuning`, opcionais e desligados. Decisões PA1 a PA17 fechadas.

- **Feito:** revisão de segurança do desenho; KB0 (PA15 revista: imagem própria `postgres:16-alpine`
  com o pgvector compilado); AG0 (P1 a P10 aceitas); AG1, o cadastro (`tech/35-agentes.md`, migration
  `0043`).
- **AG2** (2026-12-26): execução com pessoa e teste em simulação no editor, registro em "Execuções", cota, tetos, parada
  e LGPD (`tech/35-agentes.md`, migration `0050`). O agente consulta com as permissões de quem testa e não
  grava. Relato e desvios: `status-historico.md`.
- **Decidir (AG1):** organização que perde a feature ou desliga os agentes, fora de `read_only`, não
  arquiva nem exclui os que tem (em `read_only` vê, arquiva e exclui); números do plano em
  `SEED_AGENT_LIMITS` (proposta); texto do termo (modelo).
- **Sete pontos da KB0 aceitos** (2026-12-25, em `spec-conhecimento.md`, marcados **(KB0)**):
  extensão também no `template1`, vigia de memória no PDF, `STORAGE PLAIN`, teto de trechos por
  consulta, `extraBody` no OpenRouter, `shm_size` e recusa de vetor zero.
- **Depende do proprietário:** confirmar o teto de 100.000 trechos por consulta e a regra de
  corte.
- **Em aberto:** qualidade em português (roteiro no branch local `proto/kb0`; os vetores pelo
  OpenRouter foram conferidos na KB1); xAI direta, adiada pelo proprietário.
- **KB1 feita** (bases e ingestão, sem busca): `tech/36-conhecimento.md`; migration `0044`. O banco
  passa a exigir pgvector (`atualizar-template.md`). Falta pôr `/api/knowledge/*` na lista negra do
  núcleo de ferramentas, que só existe na M2 do MCP.
- **KB2** (2026-12-25): busca por vetor, `GET /api/knowledge/search`, a tela "testar busca" e o conjunto
  `conhecimento` (listar bases e buscar, com a citação numerada), sem migration.
  O chat o usa desde a AC3, com a seção "Fontes", e o agente desde a AG2. **Proprietário confirma:** limiar
  de corte 0,69 (medido, só corta o muito distante).
- **KB3** (2026-12-25): troca do modelo de vetores (`reindex.ts`, job `knowledge.reindex`, cartão na tela da base),
  sem migration. **Decidido pelo proprietário (2026-12-26):** fica como está. Cancelar ou falhar gasta a troca das
  24 h, em somente leitura não dá para cancelar, e com o modelo antigo desligado o documento novo espera a troca.
- **Fases:** faltam AG3 (espera AC4 e AC5) a AG8 e EV1 a EV3; AG4 e EV1 já podem começar.

### Item 4: otimização de contexto, CT0 a CT6 feitas

`docs/specs/otimizacao-contexto/`, PRD e SPEC aprovados em 2026-12-24: tetos em bytes
(`orcamento.json`), um dono por informação, rules do Cursor geradas e medidor no CI. PX1 a PX8
fechadas.

- **Feito:** CT1 (medidor), CT3 (fonte única das rules), CT2 (corte do fixo), CT4 (dieta das rules),
  CT5 (sob demanda: este arquivo e `status-historico.md`, "Mapa do arquivo" nos grandes, T10 e
  T11 em `falha`) e CT6 (modelo de spec, receita de domínio novo, guia do projeto derivado e rule
  de conduta do Cursor).
- **Falta:** CT-M1 a CT-M3 (uma medição ao fim de cada item); CT-F, que também corrige a régua (a
  calibração deu 2,14 bytes por token, contra 3,5).

## O que já está no código

React Router v8 Framework Mode com SSR e Hono no mesmo processo, Drizzle com RLS forçado e Better
Auth em duas instâncias (equipe e portal). O `INDEX.md` aponta o arquivo de cada área.

- **Público:** landing, blog estático, contato, `/precos` e `/legal/*`.
- **Contas:** cadastro, verificação de e-mail opcional, reset, troca de e-mail, 2FA e personificação.
- **`/app`:** organização, equipe, convites, papéis personalizados, clientes, atendimento,
  assinatura e configurações; aviso de trial, pagamento pendente e somente leitura.
- **`/portal`:** magic link, senha opcional e autocadastro por organização.
- **`/admin`:** organizações, usuários, planos, assinaturas, webhooks, configurações, atendimento,
  edição e exclusão.
- **Cobrança:** manual por padrão (`PAYMENT_PROVIDERS` vazio); módulo Stripe.
- **Base:** e-mail com fila e supressão, jobs (pg-boss), arquivos (`local` e `s3`), logs, Sentry
  opcional, backup, CI, seed (`npm run db:seed`) e Docker para VPS.

## Pendências técnicas conhecidas

- Fase 7 (Asaas), adiada.
- `npm run test:db` com `npm run dev` no ar: `billing-queue.test.ts` e `email-queue.test.ts` falham,
  porque o dev consome a fila do banco `bizu`. Rode com o dev parado.
- **Fase 11:** teste de onboarding com pessoa externa; tag `v0.1.0` e GitHub Release; relatório
  privado de vulnerabilidade e Dependabot no GitHub; certificado real do Caddy e a stack no
  Portainer (`tech/14-deploy.md`); `CODEOWNERS` usa o usuário do autor.
- **Stripe sem sandbox real:** rodar o checklist de `src/lib/payments/providers/stripe/README.md` e
  trocar as fixtures por capturas anonimizadas.
- **LGPD:** os textos de `src/lib/legal/*.md` são modelos (controlador entre colchetes, `dpo_email`
  vazio): preencher e revisar com advogado antes de ir ao ar. A exportação não inclui arquivos do
  módulo `file` nem faturas; o portal não tem o interruptor de marketing; backup antigo restaura quem
  foi excluído (RISK-011).
- **Portal:** `portal_self_signup` sem tela; quem já tem conta não se autocadastra em outra
  organização; convite sem `Reply-To` do owner; `portal_rate_limit` e `rate_limit` fora do
  `maintenance.prune`; `twoFactor` sem tela, com as rotas fechadas até haver decisão.
- `siteConfig.url`, `public/sitemap.xml` e `public/robots.txt` usam `https://example.com`: derivados
  trocam os três.
- `.env.local` antigo: `CREDENTIALS_ENCRYPTION_KEY` precisa ser base64 de 32 bytes, ou o app não sobe.
- Ainda não existem: `platform_setting.alert_email`, tela de reembolso, comando ou job para
  `rotateCredentials()`, CSV da auditoria, MRR e `/admin/jobs` no admin.
- Fontes vêm do Google Fonts; os tetos de 3 organizações por usuário e 20 papéis são constantes do
  plugin; o blog estático vira tabela quando for feature real.
- 4 alertas moderados do `npm audit`, todos em `drizzle-kit` (`tech/16-bugs-riscos.md`).
