# Índice de Contexto

Leia só o arquivo da tarefa. Caminhos relativos a `docs/context/`. Os paths do código
estão nas rules e no cabeçalho de cada arquivo.
Procura por nome (função, tabela, variável): Grep em `docs/context/`.

| Tarefa | Ler |
|---|---|
| Decisão de arquitetura ou regra | `core.md` |
| O que está pronto ou pendente; em que fase está um programa (MCP, chat, agentes) | `status.md` (relato das fases feitas: `status-historico.md`) |
| Erro de setup local | `onboarding.md` |
| Criar tabela, rota, tela, página ou domínio de contexto | `receitas.md` |
| PRD/SPEC, modelo, tokens, novo projeto | `ai-engineering.md`, `docs/specs/README.md` |
| Retenção e limpeza de mensagens (bloco R), favoritas | `tech/30-caixa-de-entrada.md`, `docs/specs/pre-producao/spec.md` ("Bloco R") |
| Fase atual da transformação em SaaS | `status.md`, `docs/specs/saas-foundation/spec-plano.md` |
| Programa WhatsApp CRM: fases, decisões transversais e modelo recomendado | `docs/specs/whatsapp-crm/plano.md` e a SPEC da feature tocada |
| MCP: autorização OAuth, conexão, token, principal, `/api/mcp`, telas de assistentes | `tech/31-mcp.md`; spec: `docs/specs/mcp/spec.md` (índice) |
| Ferramentas dos assistentes (MCP, chat, agentes): definir, executar, registrar, lista negra | `tech/37-ferramentas.md`; passo a passo: `receitas.md` |
| Camada de modelo de IA: provedor, catálogo, chave, custo, cota, tetos | `tech/33-ia-modelos.md` |
| Agentes: cadastro, versões, publicação, teto da organização, permissões, limites, teste e execuções | `tech/35-agentes.md` |
| Assistente de chat (`/app`, `/admin` e `/portal`): turno, conversa, termo, telas | `tech/34-assistente-chat.md`; spec: `docs/specs/assistant-chat/spec.md` (índice) |
| Base de conhecimento (RAG): bases, documentos, upload, extração, trechos, dado pessoal | `tech/36-conhecimento.md` |
| Agentes, base de conhecimento (RAG), ajuste por exemplos (só PRD e SPEC) | `docs/specs/agentes/spec.md` (índice) e a parte tocada |
| Otimização de contexto: orçamento, medidor, rules do Cursor, formato de rule e skill | `docs/specs/otimizacao-contexto/spec.md` |
| Caixa de entrada, atendimento: conversas, mensagens, fila, envio, tempo real, mídia | `tech/30-caixa-de-entrada.md`, `docs/specs/caixa-de-entrada/spec.md` |
| Rota, loader, `meta`, SSR, blog | `tech/05-react-router.md` |
| Endpoint `/api/*`, `requireAuth` | `tech/06-hono-api.md` |
| Schema, migration, query, RLS, escopo de plataforma (`Scope`, `withScope`, `withPlatformData`, `scopedPolicy`) | `tech/07-banco-drizzle.md` |
| Login, sessão, verificação de e-mail, perfil e foto da conta | `tech/08-auth.md` (foto: `tech/27-lgpd-arquivos.md`) |
| 2FA, sessões, personificação, CSP, CSRF, rate limit, criptografia de credenciais, leitura da auditoria | `tech/26-seguranca.md` |
| LGPD: consentimento, exportação, exclusão, retenção, arquivos, logs, Sentry, backup | `tech/27-lgpd-arquivos.md`, `lgpd.md` |
| Canais WhatsApp (Cloud API, Evolution Go): webhooks, `channel_event`, limites por plano | `tech/29-canais-whatsapp.md`, `docs/specs/whatsapp-canais/spec.md` |
| Tenant, equipe, convite, papéis, permissões, auditoria | `tech/21-tenant-rbac.md` |
| Cadastro de clientes: telefone verificado e único, `claim`, etiquetas, campos, ficha da equipe | `tech/28-crm-cadastro.md`, `docs/specs/pre-producao/spec.md` (bloco T) |
| Importação de clientes (planilha, Google Planilhas) | `tech/28-crm-cadastro.md` ("Importação de clientes"), `docs/specs/pre-producao/spec.md` ("Bloco I") |
| Admin da plataforma: `/admin`, `/api/admin/*`, organizações, usuários, planos na tela | `tech/22-admin.md` |
| Planos, preços, trial, limites, features, `read_only`, `checkLimit` | `tech/23-billing-planos.md` |
| Clientes, portal, `portalAuth`, magic link, `/app/clientes`, `/portal/**`, `requirePortalAuth` | `tech/25-portal-clientes.md` |
| Cobrança manual, checkout, assinatura, faturas, webhooks de pagamento | `tech/24-billing-cobranca.md`, `src/lib/payments/providers/README.md` |
| Tokens de design, Tailwind, dark mode | `tech/09-tema-css.md` |
| Landing, header, páginas públicas | `tech/10-site-publico.md` |
| Áreas `/app/**`, `/admin/**`, `/portal/**` | `tech/11-dashboard.md` |
| E-mail transacional, templates, bounces, Mailpit | `tech/19-email.md` |
| Jobs em segundo plano, pg-boss, filas, `JOBS_MODE`, worker | `tech/20-jobs.md` |
| Componentes base | `tech/12-shadcn-ui.md` |
| Docker, VPS, `compose.prod.yml`, Caddy, variáveis de ambiente, backup e restauração | `infra-deploy.md`, `tech/14-deploy.md` |
| Receber atualizações do template em um projeto derivado, CHANGELOG, versão | `atualizar-template.md` |
| Lint, testes, CI | `tech/15-qualidade.md` |
| Bug ou risco conhecido | `tech/16-bugs-riscos.md` |

**Consulta eventual, em `tech/`:** `01-visao-geral.md`, `02-stack.md`,
`03-estrutura-pastas.md`, `04-scripts.md`, `17-roadmap.md`,
`18-conclusao.md`.

**Arquivo morto:** `archive/`, só por pedido explícito.
