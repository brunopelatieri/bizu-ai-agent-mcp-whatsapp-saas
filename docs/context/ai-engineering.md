# AI Software Engineering

- **Escopo:** Método de trabalho com agentes, economia de tokens e adaptação do template.
- **Specs relacionadas:** nenhuma citada
- **Paths do código:** não declarado
- **Inspiração:** padrões do [ECC](https://github.com/affaan-m/everything-claude-code),
  adaptados à mão. Nada dele foi clonado ou instalado, e este projeto não depende dele.

## Princípio

Mantenha enxuta a janela de contexto e persista o resto em arquivos. Tudo que é
carregado em toda sessão custa tokens em toda mensagem; o que fica em arquivo
custa só quando é lido.

## Fluxo

| Etapa | Saída | Regra |
|---|---|---|
| PRD | `docs/specs/<feature>/prd.md` (`/prd`) | O quê e por quê, sem detalhe técnico. Feature relevante começa aqui, antes do código |
| SPEC | `docs/specs/<feature>/spec.md` (`/spec`) | Como, com plano em etapas verificáveis |
| Plano | Onde entra | Pública SSR, API Hono, `/app`, `/admin` ou `/portal` |
| Implementação | Código | Mudanças pequenas e cirúrgicas, verificáveis por etapa, seguindo o plano |
| Verificação | `npm run lint`, `typecheck`, `test`, `test:db` (Postgres do Docker) e `build` | Cada etapa confirmada antes da próxima |
| Revisão | `/code-review`; `/security-review` em auth, tenant, billing e webhooks | Antes de entregar, de preferência em sessão nova |
| Contexto | `docs/context/` | Atualizado no mesmo trabalho |

Os níveis de contexto estão em `docs/context/core.md`.

## Técnicas de economia

**Na arquitetura do contexto:**

1. **Roteamento por índice:** o INDEX diz o que ler; o agente não explora às cegas.
2. **Rules por escopo:** toda rule de domínio tem `paths:`. Rule sem `paths:` carrega sempre.
3. **Skills sob demanda:** só a `description` fica carregada, então mantenha-a curta.
4. **Uma fonte por fato:** duplicar regra em dois arquivos duplica custo e cria divergência.
5. **Arquivo morto:** histórico fica fora do caminho padrão de leitura.

**Durante a sessão:**

6. **Leitura cirúrgica:** busque primeiro e leia só o trecho necessário.
7. **Subagentes para busca ampla:** a pesquisa fica no contexto deles; volta só a conclusão.
   Cada subagente paga de novo o bloco fixo (`CLAUDE.md` e o que ele importa).
8. **Compactação em pontos naturais:** depois da pesquisa, antes da implementação, ao
   fechar um marco ou após abandonar uma abordagem. Evite no meio da implementação. Antes de
   compactar, grave o estado no arquivo do plano: as rules com `paths:` saem do contexto e só
   voltam quando o arquivo coberto é tocado de novo.
9. **Sessão nova para tarefa nova:** e também para revisar, sem o viés de quem implementou.
10. **Poucos MCPs ativos:** as descrições das ferramentas também ocupam contexto.

**Fora do modelo:**

11. **Hooks, se forem úteis:** verificações determinísticas rodam fora do contexto.
    Este template não ativa nenhum por padrão.
12. **Memória como pista:** resumos de sessões anteriores podem estar defasados;
    confirme no código antes de agir.

## Escolha de modelo

Discuta o modelo antes de tarefas relevantes. A regra é usar o mais leve que resolve.

| Tipo de tarefa | Modelo | Motivo |
|---|---|---|
| Busca, resumo, edição mecânica | Leve (Haiku) | Pouco raciocínio, maior volume |
| Implementação guiada por SPEC, refatoração localizada | Equilibrado (Sonnet) | Melhor custo-benefício no dia a dia |
| PRD/SPEC complexos, arquitetura, bug difícil, segurança | Forte (Opus) | O erro de decisão custa mais que os tokens |

## Orçamento de contexto

- Os tetos e o motivo de cada um moram em `docs/context/orcamento.json`; aqui não se repetem
  números. Teto só muda junto com uma linha nova em `docs/context/contexto-medicoes.md`.
- A unidade é o byte UTF-8 com fim de linha LF; contar linhas esconde tabelas longas. Token é
  só exibição, a bytes ÷ 3,5. A calibração com `/context` deu cerca de 2,1; a constante se
  corrige no ajuste final (`docs/specs/otimizacao-contexto/spec-plano.md`, CT-F).
- Meça com `/context-budget` ou `npm run context:budget`; o CI roda `npm run context:check`.
- INDEX: uma linha por tarefa. Paths ficam nas rules, não no índice.
- Rule é a lista do que não quebrar no domínio; como funciona vai para o arquivo de domínio.

## Adaptar para um novo projeto

Para as tarefas de código, siga `docs/context/receitas.md`.

1. Confirme o encaixe: o template é para SaaS multi-tenant com cobrança. Um projeto
   de cliente único pode usá-lo removendo módulos, mas carrega camadas a mais.
2. Reescreva "Domínio" e "Regras inegociáveis" no `CLAUDE.md`.
3. Atualize `docs/context/core.md` e `docs/context/status.md`.
4. Crie um arquivo em `docs/context/` para cada domínio de negócio novo.
5. Para cada domínio, crie rule com `paths:` e, se for grande, skill `ctx-<domínio>`.
6. Registre os arquivos novos no INDEX e remova o que não se aplica.
7. Escolha onde o Postgres roda. Só muda a `DATABASE_URL`.
8. Remova os módulos que não usa: apague a pasta do provedor e tire o id da variável
   de ambiente que o registra.
9. Comece a primeira feature por `/prd`.
