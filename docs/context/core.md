# Núcleo do Bizu SaaS

- **Escopo:** Objetivo, arquitetura em alto nível, regras de decisão e manutenção do contexto.
- **Specs relacionadas:** `docs/specs/saas-foundation/`
- **Paths do código:** `src/api/app.ts`, `src/server.ts`, `src/routes.ts`, `src/lib/env.ts`

## Como o agente atualiza o próprio contexto

**Quando:** no mesmo trabalho da mudança de código, antes do `/code-review`.

**Como:**

1. Localize no `docs/context/INDEX.md` o arquivo do domínio tocado.
2. Edite esse arquivo. Não crie resumo paralelo nem duplique regra em outro lugar.
3. Se surgiu um arquivo ou uma responsabilidade nova, ajuste o INDEX. Se os paths
   mudaram, ajuste as rules e o cabeçalho do arquivo.
4. Se a decisão deve valer para agentes futuros, ajuste a rule do domínio.
5. Arquivo grande tem a seção "Mapa do arquivo" logo abaixo do cabeçalho, uma linha por
   seção: ao criar, renomear ou apagar seção, ajuste o mapa. Os limites estão em
   `orcamento.json` (`semMapa` e `arquivoGrande`). Acima do segundo, prefira dividir por
   subtema e registre no INDEX.

**Níveis de contexto:**

| Nível | Conteúdo | Carregamento |
|---|---|---|
| Fixo | `CLAUDE.md`, INDEX, rules sem `paths:` e descrições de skills | Toda sessão; teto em `docs/context/orcamento.json` |
| Por escopo | Rules com `paths:`/`globs` | Ao tocar os arquivos cobertos |
| Sob demanda | `docs/context/**` e skills `ctx-*` | Quando a tarefa pede |
| Arquivo morto | `docs/context/archive/` | Só por pedido explícito |

## Objetivo

Ponto de partida open source para qualquer SaaS. Quem clona, configura e roda tem um
sistema funcional com as áreas de login prontas e foca no domínio do produto.

Entrega planejada (ver `docs/specs/saas-foundation/prd.md`):

- Quatro níveis de login: proprietário da plataforma, owner do tenant, colaboradores
  com papéis configuráveis e clientes/leads com portal próprio.
- Multi-tenant com `tenant_id` na aplicação e Row Level Security no Postgres.
- Trial configurável pelo proprietário, planos, assinaturas e pagamentos em módulos
  (Stripe e Asaas primeiro; Mercado Pago, Pagar.me e PagBank sobre a mesma interface).
- Cobrança manual como padrão: sem módulo ativo, o proprietário marca em `/admin` quem pagou
  (`docs/specs/cobranca-manual/spec.md`).
- Verificação de e-mail por link, opcional (`EMAIL_VERIFICATION_REQUIRED`), e-mail transacional com provedor
  substituível e jobs no próprio Postgres.
- Portável: qualquer VPS com Docker e um Postgres, sem fornecedor obrigatório.

## Arquitetura

```text
React Router v8 Framework Mode (SSR global)
  |
  |-- Rotas públicas com SSR: /, /sobre, /projetos, /contato, /blog, /blog/:slug
  |-- Rotas de auth standalone: /login, /cadastro, /verificar-email, /esqueci-senha, /redefinir-senha, /convite/:id
  |-- /app/**     owner e equipe do tenant, client-only
  |-- /admin/**   proprietário da plataforma, client-only (fase 5)
  `-- /portal/**  clientes e leads do tenant, client-only

Hono API no mesmo processo:
  |-- src/server.ts        valida env, monta a API e o SSR
  |-- src/api/app.ts       /api/* (health, me, contact; auth e webhooks nas fases seguintes)
  `-- src/lib/env.ts       variáveis validadas com Zod

Dados:
  |-- Drizzle ORM + postgres.js -> qualquer Postgres
  |-- bizu_owner (DIRECT_URL): migrations, seed, fila
  `-- bizu_app (DATABASE_URL): runtime, sem BYPASSRLS

Serviços locais (docker-compose.yml): Postgres 16 e Mailpit.
```

## Regras de Decisão

As regras que nunca se quebram estão no `CLAUDE.md`, uma linha cada. Aqui fica o que ele não diz:

- Rota de plataforma usa `requirePlatform`.
- Módulo opcional, além da pasta própria, é registrado por variável de ambiente: quem deriva o
  template liga e desliga sem editar código.
- Variável de ambiente passa por `src/lib/env.ts`, que a valida na subida: variável nova entra lá e
  no `.env.example`.

## Quando Atualizar Contexto

Atualize este arquivo e o arquivo do domínio em `docs/context/tech/` quando mudar:

- Arquitetura, rotas, stack ou dependências relevantes.
- Deploy, Docker, Portainer ou variáveis de ambiente.
- Banco, schema, papéis do Postgres ou RLS.
- Estratégia de auth, tenant, billing ou das áreas autenticadas.
- Convenções de IA.

Se a mudança afetar onboarding, atualize também `README.md`.
Se a mudança afetar agentes/LLMs, edite a rule em `.claude/rules/` e gere o `.cursor/rules/`
com `npm run rules:sync`.
