# Receitas

- **Escopo:** Passo a passo das tarefas mais comuns em um projeto derivado.
- **Specs relacionadas:** nenhuma citada
- **Paths do código:** `src/db/schema.ts`, `src/api/app.ts`, `src/routes.ts`, `src/lib/constants/`

## Personalizar a marca

1. Edite `siteConfig` em `src/lib/constants/navigation.ts`: nome, descrição, URL e links.
2. Troque os arquivos de imagem em `public/` e as URLs de `sitemap.xml` e `robots.txt`.
3. Ajuste os títulos em `src/routes/*.tsx` e as seções de `src/components/landing/`.
4. Remova o que for da demonstração: `src/lib/constants/projects.ts`, posts de exemplo
   em `src/lib/content/posts.ts` e os cards de exemplo de `/app`.

## Adicionar uma variável de ambiente

1. Declare em `src/lib/env.ts` (obrigatória, opcional ou condicional em `superRefine`).
2. Acrescente em `.env.example` com comentário de uso e valor de exemplo.
3. Leia com `getEnv().NOME`; não use `process.env` fora de `env.ts`.
4. Se for segredo, o exemplo começa com `change-me` para ser recusado em produção.
5. Se o CI precisar dela, inclua em `env:` de `.github/workflows/ci.yml`.

## Criar uma tabela

Em `src/db/schema.ts`:

```ts
export const notes = pgTable("notes", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  title: text("title").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "string" })
    .notNull()
    .defaultNow(),
});
```

Depois gere e aplique a migration:

```bash
npm run db:generate
npm run db:migrate
```

## Criar uma rota privada

Em `src/api/app.ts`, use `authRateLimit` e `requireAuth`, e **filtre sempre pelo dono**. O middleware só
prova quem é o usuário; quem decide o que ele pode ver é a query.

```ts
api.get("/api/notes", authRateLimit, requireAuth, async (c) => {
  const user = c.get("user");
  const rows = await getDb()
    .select()
    .from(notes)
    .where(eq(notes.userId, user.id));

  return c.json({ notes: rows });
});
```

- Valide a entrada com `zValidator` e um schema em `src/lib/schemas/`.
- Enquanto não houver provedor de autenticação, estas rotas respondem 401 ou 503.
- Envolva o acesso ao banco em `try/catch` e registre com `logError`.
- Teste com `api.request()`, como em `src/api/app.test.ts`.

## Criar uma tela em /app

1. Crie o route module em `src/routes/app.notes.tsx`, com `meta` e sem `loader`.
2. Registre em `src/routes.ts`, dentro do layout de `/app`.
3. Adicione o item em `src/lib/constants/app-nav.ts` (menu e título).
4. Busque os dados com TanStack Query e `apiFetch`, seguindo `AccountCard`.

```ts
const { data } = useQuery({
  queryKey: ["notes"],
  queryFn: () => apiFetch<{ notes: Note[] }>("/api/notes"),
});
```

## Criar uma ferramenta de assistente

Vale para o MCP, o chat e os agentes. Antes, a spec: ação de saída ou de compromisso não vira ferramenta sem spec
própria. O funcionamento está em `docs/context/tech/37-ferramentas.md`.

1. **A rota já existe?** A ferramenta só chama rota da API, a mesma da tela. Faltou rota, crie-a primeiro, com as guardas.
2. **Escreva o teste** em `src/lib/tools/catalog/<conjunto>.test.ts`, com `runForTest`: faça a API devolver **mais** do que
   deve sair e confira a resposta inteira com `toEqual`. Cubra também sem permissão (`calls` vazio).
3. **Defina** em `src/lib/tools/catalog/<conjunto>.ts`:

   ```ts
   export const listarEtiquetas = defineTool({
     name: "listar_etiquetas", // verbo_recurso, sem acento
     set: "basico",
     category: "read",
     permission: "customer:read", // a mesma da rota; null = só ser membro
     title: "Listar etiquetas",
     description: "O que faz, o que devolve e o que não faz. De 20 a 350 caracteres.",
     input: { pagina: pageField() }, // campos de `fields.ts`, todos com descrição
     routes: { etiquetas: { method: "GET", path: "/api/tags" } },
     async execute(ctx, args) {
       const response = await ctx.call("etiquetas");
       if (!response.ok) return response.failure;
       return ok(pageOf(response.data, "tags", args.pagina, ({ id, name }) => ({ id, nome: name })));
     },
   });
   ```

   Rota com id: `path: "/api/customers/:id"`, `params: { id: "uuid" }` e `ctx.call("cliente", { params: { id: args.id } })`.
4. **Conjunto novo:** exporte a lista do arquivo e some-a em `catalog/index.ts`. O nome já precisa estar em `sets.ts`.
5. **Nome à mão:** acrescente em `EXPECTED` (`registry.test.ts`), rode `npx vitest run src/lib/tools -u` e **leia** o diff do
   snapshot. Se o peso passar do teto, encurte a descrição; não suba o teto.
6. **Contra o banco:** a ferramenta nova já entra nos laços de `tests/db/tool-call.test.ts` (estranho, suspensa, linha sem
   conteúdo) se tiver a permissão em `accessOf`; some o que for próprio dela.
7. Atualize a tabela do conjunto em `tech/37-ferramentas.md`.

**Se ela grava** (`category: "write"`), some:

1. `additive: true` só se acrescenta e pode ser repetida. Se troca ou tira algo, `confirmation: "token"`, o campo
   `confirmacao: confirmationField()` e, antes da rota de escrita:

   ```ts
   const pending = await ctx.requireConfirmation(
     args, // o objeto inteiro da chamada
     { title: `Renomear ${quoted(antes)}`, lines: [`Nome: de ${quoted(antes)} para ${quoted(args.nome)}`] },
     { state: { antes } }, // tudo o que o resumo mostra
   );
   if (pending) return pending;
   ```
2. Recuse o que a rota recusaria **antes** do resumo. Ninguém confirma um pedido inválido.
3. Rota da caixa de entrada: acrescente em `INBOX_WRITABLE` (`routes.ts`), senão a guarda recusa o assistente.
4. Testes: uma linha em `WRITES` (`catalog/escrita.test.ts`) e uma em `WRITE_ARGS` (`tests/db/tool-write-helpers.ts`), que a leva à matriz de
   papéis e ao isolamento entre organizações.

No chat toda escrita vira um cartão que a pessoa confirma com um clique. A de `confirmation: "none"` deve declarar o que o cartão mostra (sem isso saem os argumentos crus, com ids):

   ```ts
   preview: {
     routes: { etiquetas: { method: "GET", path: "/api/tags" } }, // só GET
     describe: async (ctx, args) => ({ title: "Criar um cliente", lines: [`Nome: ${quoted(args.nome)}`] }),
   },
   ```

Nos agentes a escrita ainda não sai (AG3). Pedido de exclusão, no chat, só na AC5.

**Se ela exclui** (`category: "delete"`), ela só pede. Precisa de decisão e de spec, porque tira algo sem volta:

1. `confirmation: "human"`, `hourlyLimit`, só rotas `GET` em `routes` e o `approval` de `tech/37-ferramentas.md` ("Pedido de exclusão"). O
   `execute` é uma linha: `ctx.requestApproval(id)`.
2. Em `target.read`, `state` leva tudo o que `label` e `impact` mostram; o texto do impacto é o da tela (`src/lib/format/deletion-impact.ts`).
   Se alguma ferramenta muda o nome do registro, ponha em `details` o que nenhuma muda.
3. O `DELETE` entra na lista nominal de `define-tool.ts`. Rota da LGPD, da equipe, de canal ou de cobrança nunca entra.
4. Testes: uma linha em `CASES` (`approval.test.ts`) e uma em `WRITE_ARGS`.

## Domínio novo: arquivo, rule, skill e linha do índice

Domínio é uma parte do produto com código próprio (agenda, estoque). Faça os passos no mesmo
trabalho que cria o código: rule sem arquivo coberto reprova. Os tetos, citados abaixo pelo nome
da chave, estão em `docs/context/orcamento.json`.

1. **Arquivo de domínio:** crie `docs/context/tech/NN-<dominio>.md`, com o próximo número livre.
   É onde fica como o domínio funciona. Comece pelo cabeçalho:

   ```markdown
   # <Domínio>

   - **Escopo:** <o que o arquivo cobre>
   - **Specs relacionadas:** <`docs/specs/...` ou nenhuma>
   - **Paths do código:** `src/lib/<dominio>/`, `src/api/<dominio>.ts`
   ```

   Acima de `semMapa.limiteBytes`, ele ganha `## Mapa do arquivo` logo abaixo do cabeçalho.

2. **Rule:** crie `.claude/rules/<dominio>.md`, só com o que não se pode quebrar:

   ```markdown
   ---
   description: <uma linha sobre o domínio>
   paths:
     - "src/lib/<dominio>/**"
     - "src/api/<dominio>.ts"
   ---

   # <Domínio>: o que não quebrar

   - <Restrição que se confere ao editar: sempre, nunca ou só por.>

   Detalhe e motivo: `docs/context/tech/NN-<dominio>.md`.
   ```

   - O frontmatter aceita só `description` e `paths`, os dois obrigatórios; glob sempre entre
     aspas, e `description` com `: ` também.
   - Toda entrada de `paths` casa com um arquivo que existe (`globSemArquivo`).
   - Um arquivo de código casa com no máximo uma rule de domínio. Por cima dela só entram as rules
     listadas em `camadas`. Se outra rule de domínio já cobre o caminho, estreite a entrada dela.
   - Não repita o `CLAUDE.md` nem outra rule. Tamanho: `ruleCorpo`, `cargaPorArquivo`,
     `ruleItem` e `rulePaths`.

3. **Cursor:** `npm run rules:sync` gera `.cursor/rules/<dominio>.mdc`. Não o edite à mão.

4. **Skill, só se há leitura em ordem a indicar** (mais de um arquivo, ou um arquivo acima de
   `semMapa.limiteBytes`): crie `.claude/skills/ctx-<dominio>/SKILL.md`. Descrição:
   `skillDescricao`.

   ```markdown
   ---
   name: ctx-<dominio>
   description: Use ao planejar mudança em <três a seis termos que a pessoa diria>.
   ---

   Leia nesta ordem, só o que a tarefa pede:

   1. `docs/context/tech/NN-<dominio>.md`: a seção da tarefa.
   2. `docs/specs/<feature>/spec.md`, se a feature está em andamento.

   As regras do domínio carregam sozinhas ao abrir o código (`.claude/rules/<dominio>.md`).
   Mudou o que esses arquivos descrevem: atualize-os no mesmo trabalho.
   ```

5. **Índice:** acrescente na tabela de `docs/context/INDEX.md` uma linha, sem caminho de código
   e dentro de `indexLinha`:

   ```markdown
   | <como a pessoa pediria a tarefa> | `tech/NN-<dominio>.md` |
   ```

6. **Confira:** `npm run context:check` e `npm run rules:check`.

Para remover um domínio, apague o código, o arquivo de domínio, a rule, a skill e a linha do
índice; depois rode `npm run rules:sync`, que apaga o `.mdc`, e os dois comandos do passo 6.

## Adicionar um provedor de IA

1. Crie `src/lib/ai/providers/<id>/index.ts` com `default: AiProviderModule` (`src/lib/ai/types.ts`); copie o mais parecido.
2. Passe chave e endereço explícitos, desligue a guarda de dados e use em `validateKey` um endereço que exija a chave.
3. Declare `AI_<ID>_API_KEY` em `src/lib/env.ts` e siga "Adicionar uma variável de ambiente"; repasse em `docker/compose.prod.yml`.
4. Pacote em versão exata. Cubra o corpo do pedido e os erros em `src/lib/ai/providers.test.ts`.
5. Inclua o id em `scripts/check-module-removal.mjs` e rode `npm run check:module-removal -- ai_<id>`.

## Adicionar um modelo de IA

Sem código: `/admin/ia`, aba "Modelos", com o id exato do provedor, a janela, as capacidades e os preços em dólar por
milhão de tokens. Sem preço de entrada e de saída ele não roda com a chave da plataforma.

## Adicionar recursos opcionais

O template não instala o que nem todo projeto usa. Quando precisar:

| Recurso | Pacote | Observação |
|---|---|---|
| Tabelas ricas | `@tanstack/react-table` | Junto com o componente `table` do shadcn/ui |
| Gráficos | `recharts` | Use os tokens `chart-1` a `chart-5` |
| Datas | `date-fns` | Formate em pt-BR |

## Criar uma página pública

1. Crie o route module em `src/routes/`, com `meta`.
2. Use `loader` só para dados públicos e indexáveis.
3. Registre em `src/routes.ts` e adicione o link em `src/lib/constants/navigation.ts`.
4. Inclua a URL em `public/sitemap.xml`.
