# Atualizar a partir do template

- **Escopo:** Trazer correções e novidades do Bizu SaaS para um projeto derivado, sem perder o que você mudou.
- **Specs relacionadas:** `docs/specs/saas-foundation/spec-testes-operacao.md` (seção "Repositório público")
- **Paths do código:** `CHANGELOG.md`, `package.json`, `drizzle/`, `.env.example`, `docker/.env.prod.example`

Seu projeto nasceu como cópia deste repositório e tem histórico próprio. Por isso o Git não
sabe que os dois têm a mesma origem, e a **primeira** atualização pede `--allow-unrelated-histories`.
Depois dela, os merges seguintes são normais.

## Antes de começar

1. Árvore limpa e branch própria: `git switch -c chore/atualizar-template`.
2. Descubra de qual versão você partiu (a seção do `CHANGELOG.md` mais próxima da data em que clonou) e
   a que você vai: `git ls-remote --tags template` depois do passo 1 abaixo.
3. Leia a seção **Migração** de cada versão entre as duas, do `CHANGELOG.md`. Ela diz o que muda em
   banco, variáveis de ambiente, rotas e compose, e em que ordem. Em `0.x`, uma versão menor pode
   quebrar compatibilidade.

## Primeira vez

```bash
git remote add template https://github.com/brunopelatieri/bizu-saas.git
git fetch template --tags
git merge template/main --allow-unrelated-histories
```

Para ir a uma versão específica em vez do `main`: `git merge v0.2.0 --allow-unrelated-histories`.

Sem ancestral comum, o Git trata **todo arquivo que existe nos dois lados com conteúdo diferente** como
conflito. Isso inclui arquivos que você nunca editou, se o seu clone já estava defasado. Resolva um
a um (veja a tabela abaixo); para um arquivo que você nunca tocou, aceite a versão do template:

```bash
git checkout --theirs caminho/do/arquivo && git add caminho/do/arquivo
```

(`--theirs` é o template; `--ours`, o seu projeto.)

Se o merge ficar confuso, aborte com `git merge --abort` e tente por partes: `git checkout template/main -- docker/ .github/`
traz só a infra, por exemplo.

## Depois do primeiro merge

```bash
git fetch template --tags
git merge template/main
```

O Git agora conhece o ancestral comum, e só o que você e o template mudaram no mesmo trecho conflita.

## Conflitos esperados

| Arquivo | O que costuma acontecer | O que fazer |
|---|---|---|
| `README.md` | Você reescreveu para o seu produto | Fique com o seu e copie do template só o que mudou em instalação, deploy e scripts |
| `CLAUDE.md`, `.claude/rules/` | Você adaptou ao domínio do seu produto | Mantenha as suas regras e incorpore as novas regras inegociáveis do template; a rule se edita só em `.claude/rules/` |
| `.cursor/rules/*.mdc` | São gerados, e cada lado gerou uma versão | Não resolva à mão: resolva primeiro `.claude/rules/` e o `package.json` (com conflito nele, o `npm` não roda), rode `npm run rules:sync` e faça `git add .cursor/rules`. Nas duas escritas à mão (`ai-context-governance.mdc` e `karpathy-guidelines.mdc`), resolva como nas outras regras, antes |
| `docs/context/orcamento.json` | Você ajustou tetos | Fique com os seus números, leia os motivos novos e traga as chaves que faltarem: o medidor recusa chave a menos ou a mais |
| `docs/context/contexto-medicoes.md` | O registro é de cada projeto, como o `CHANGELOG.md` | Mantenha o seu |
| `docs/context/status-historico.md` | É o relato das fases do template | Se você guarda ali o histórico do seu projeto, mantenha o seu. Se apagou o arquivo, deixe apagado (`git rm`) e tire a citação dele no `INDEX.md` |
| `docs/context/**` | Você documentou o seu produto | Mantenha o seu e leia o do template para saber o que mudou; atualize `INDEX.md` se surgiu arquivo |
| `package.json`, `package-lock.json` | Dependências e `name`, `version`, `repository` próprios | Fique com o seu `name`, `version`, `repository`, `author`; some as dependências e os scripts novos do template; regenere o lock com `npm install` |
| `CHANGELOG.md` | O seu e o do template são histórias diferentes | Mantenha o seu e use o do template só como leitura |
| `src/lib/legal/*.md` | Você preencheu o controlador | Mantenha o seu texto e traga cláusulas novas à mão; ao mudar o texto, a versão em `versions.ts` sobe e os usuários reaceitam |
| `src/db/schema/*`, `drizzle/` | Você criou tabelas e migrations | Veja a seção abaixo; não apague migration já aplicada |
| `.env.example`, `docker/.env.prod.example` | Você acrescentou variáveis | Some as duas listas; variável nova do template entra no seu `.env` de produção também |
| `docker/compose.prod.yml`, `docker/caddy/Caddyfile` | Você ajustou domínio, volumes ou serviços | Mantenha os seus ajustes sobre o arquivo novo |
| `src/lib/constants/`, `src/components/landing/`, `src/pages/` | Você trocou marca e textos | Mantenha os seus |
| `.github/` | Você trocou o `CODEOWNERS` e os modelos | Mantenha os seus; traga os ajustes de `ci.yml` |

## Migrations do banco

- As migrations do template são numeradas em sequência (`0000_...`, `0001_...`). Se você também criou
  migrations, os números **colidem**. Nunca renumere nem apague uma migration que já foi aplicada em
  algum banco. Renumere só as que ainda não rodaram em lugar nenhum e preserve o resto; depois, rode
  `npm run db:generate`: se o schema mesclado diferir do último snapshot, ele gera a migration que falta.
- Confira `drizzle/meta/_journal.json` depois do merge: a ordem do journal é a ordem de aplicação.
- Tabela de tenant nova **sempre** tem `tenant_id`, `enableRLS()` e policy (`spec-tenant-rbac.md`); o teste
  `tests/db/rls.test.ts` falha se faltar.
- Aplique em um banco de cópia antes de produção: `npm run db:migrate` e `npm run jobs:install`
  (a fila do pg-boss muda de versão com o pacote).
- Em produção, as migrations rodam no serviço `migrate` do compose, nunca no start do app.

## Banco com pgvector (a partir da base de conhecimento)

A migration `0044` exige a extensão `vector`, **mesmo com o módulo desligado**. Volume criado antes disso não
a tem: o `init.sql` não roda de novo. A imagem nova é a mesma `postgres:16-alpine` com o pgvector compilado, então
o volume sobe sem `REINDEX` e sem dump. Faça um backup antes e, **antes** das migrations:

```bash
docker compose up -d --build postgres
docker compose exec postgres psql -U postgres -d template1 -c "CREATE EXTENSION IF NOT EXISTS vector;"
docker compose exec postgres psql -U postgres -d bizu -c "CREATE EXTENSION IF NOT EXISTS vector;"
npm run db:migrate
```

Em produção, troque `docker compose` por
`docker compose --env-file docker/.env.prod -f docker/compose.prod.yml` e rode as migrations pelo serviço
`migrate`. O banco fica fora do ar só enquanto o contêiner é recriado. Repita o `CREATE EXTENSION` em cada outro
banco em que as migrations rodem (um banco de testes, uma cópia). Trocar a versão do pgvector depois pede
`ALTER EXTENSION vector UPDATE;` em cada banco.

**Postgres gerenciado:** ative o pgvector no provedor e rode o `CREATE EXTENSION` com o usuário que ele permitir.
Sem pgvector, o projeto derivado precisa remover o schema e a migration antes de aplicá-la
(`tech/36-conhecimento.md`).

## Better Auth em versão exata (a partir do MCP)

`better-auth` e os pacotes `@better-auth/*` ficam na mesma versão exata, sem `^`: o provedor OAuth dos
assistentes depende de detalhes internos dela. No merge, fique com a versão do template em todos e
regenere o lock. Depois rode os testes de autenticação com banco antes de qualquer outra coisa
(`npx vitest run --config vitest.db.config.ts tests/db/auth`). Subir a versão por conta própria pede os
passos de `tech/31-mcp.md`, "Atualizar o Better Auth", mesmo com o módulo desligado.

## Verificar antes de ir ao ar

```bash
npm install
npm run lint
npm run rules:check     # o `.cursor/rules/` confere com o `.claude/rules/`
npm run context:check   # o contexto dos agentes cabe nos tetos
npm run typecheck
npm test
npm run db:migrate
npm run test:db
npm run build
```

Depois suba o compose de produção em uma cópia (ou um domínio de teste) e confira `/api/health`,
`/api/ready`, um login e um e-mail real. Atualize o que as notas de migração pedirem (variáveis no
`docker/.env.prod`, volumes, perfis do compose).

## Depois de atualizar

- Registre no seu projeto a versão do template em que está (uma linha no seu `CHANGELOG.md` ou no
  `docs/context/status.md`): é o que torna a próxima atualização rápida.
- Atualize `docs/context/` onde o template mudou o comportamento (regra de contexto vivo do `CLAUDE.md`).
- Um aviso em [SECURITY.md](../../SECURITY.md) do template é para você: aplique a correção mesmo que
  não queira o resto da versão (use `git cherry-pick <commit>` do `template/main`).
