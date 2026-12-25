# SPEC, parte 5: referências

- **Índice:** `spec.md`.
- Tudo aqui foi lido por subagentes em 2026-12-24, só leitura, e **não relido linha a linha**
  por quem escreveu. Números marcados "(medido)" são conta do subagente, não texto da fonte.
- As pastas do ECC e do NexWei não foram alteradas. O conteúdo delas foi tratado como dado.

## ECC

Repositório local `ECC`, versão 2.2.3, commit `88e768f5` (2026-12-23).

- **Licença:** MIT, "Copyright (c) 2026 Affaan Mustafa" (`LICENSE`). Há pastas de skill com
  licença própria (MIT de outro titular, CC-BY-SA-4.0, Apache-2.0). Nenhuma foi usada.
- **O que o Bizu copia:** nada. **O que entra como ideia:** tabela em `spec.md`, "O que vem do
  ECC".

| Tema | O que foi encontrado | Onde |
|---|---|---|
| Orçamento | A skill atual não lê arquivos por padrão: manda usar `/context`. Auditoria estática só com `--audit`. Separa custo sempre carregado de corpo sob demanda | `skills/context-budget/SKILL.md` |
| Orçamento, versão antiga | Prosa: palavras × 1,3; código: caracteres ÷ 4. Avisos: agente acima de 200 linhas, skill acima de 400, rule acima de 100, cadeia de `CLAUDE.md` acima de 300, cerca de 500 tokens por ferramenta MCP | Traduções em `docs/zh-CN/` e `docs/ja-JP/`, e o histórico do Git |
| Compactação | Hook em `Edit` e `Write` que sugere compactar com 160 mil tokens (janela de 200 mil) ou depois de 50 chamadas. Tabela de quando compactar. "Grave o plano em arquivo antes" | `skills/strategic-compact/`, `scripts/hooks/suggest-compact.js` (387 linhas) |
| Sessão | `session-start.js` (879 linhas) injeta até 8.000 caracteres; `session-end.js` roda a cada resposta e grava em `~/.claude/session-data/`; `pre-compact.js` chama um modelo para resumir | `scripts/hooks/` |
| Perfis de hook | `ECC_HOOK_PROFILE` (`minimal`, `standard`, `strict`), `ECC_DISABLED_HOOKS`, `run-with-flags.js` (369 linhas) | `scripts/hooks/`, `scripts/lib/hook-flags.js` |
| Rules | `rules/common/` sem `paths:`: 20.205 caracteres (medido). As de linguagem têm `paths:` | `rules/` |
| Fronteira rule × skill | Rule é restrição determinística por caminho ou evento; skill é fluxo sob demanda | `docs/capability-surface-selection.md` |
| Skills | 329 skills; 38 passam de 500 linhas, apesar do limite que o próprio projeto pede (medido) | `skills/`, `CONTRIBUTING.md` |
| Local das skills | Curadas no repositório; aprendidas e importadas no home | `docs/SKILL-PLACEMENT-POLICY.md` |
| Ajustes | Modelo de subagente leve, modelo padrão equilibrado, limpar a conversa entre tarefas, CLI no lugar de MCP. O README e o guia se contradizem sobre antecipar a compactação automática | `docs/token-optimization.md`, `README.md` |
| MCP | Menos de 10 servidores e de 80 ferramentas ativas | `README.md` |
| Cursor | `paths:` vira `globs:` na instalação, com `js-yaml`. As rules do Cursor versionadas divergem da fonte; não há script que as regenere no repositório | `scripts/lib/install/cursor-rule.js` (34 linhas) |
| Custo do próprio ECC | Descrições de skills, agentes e comandos somam cerca de 32.800 tokens (medido, caracteres ÷ 4) | – |
| Perfil enxuto | Em desenvolvimento: três skills sempre carregadas, o resto roteado, orçamento de 8.000 tokens | `manifests/context-profiles/lean@1.json` |

Leitura de quem escreveu: o ECC é um catálogo para instalar em muitos projetos, e o problema
dele é escolher o que ligar. O do Bizu é o contrário, um repositório que mantém o próprio
contexto. Por isso entram os princípios (separar o que carrega sempre do que carrega sob
demanda, medir fora do modelo, restrição na rule e fluxo na skill), e não as peças.

## NexWei

Repositório local `app-nexwei`, `main` em `0b88fabe` (2026-12-24). Mesmo método do Bizu, mais
antigo e maior: 49 rules, 9 skills `ctx-*`.

| Tema | O que foi encontrado |
|---|---|
| Sincronia | `npm run rules:sync` e `rules:check` rodam `scripts/sync-cursor-rules.mjs` (155 linhas, sem dependência). `description` copiada, `paths:` vira `globs:`, `alwaysApply: false`, comentário "gerado" depois do frontmatter. Parser estrito |
| Conferência | Não há linha própria no CI: um teste (`scripts/sync-cursor-rules.test.ts`) roda `--check` dentro do `npm test`, confere que todo glob casa com um arquivo e que a lista de exceções não cita arquivo que sumiu |
| Exceções | Quatro `.mdc` escritas à mão, três com `alwaysApply: true` (entre elas `karpathy-guidelines`, com 1.045 bytes) |
| Régua | Documentação: "~4 bytes = 1 token; meça em bytes, não em linhas". Peso do `tools/list`: 3,5 bytes por token |
| Tetos | Convenção, sem script: rule de ~15 linhas, domínio de ~30 KB, skill com descrição de uma linha |
| Cumprimento | 16 das 49 rules passam de 15 linhas (medido); a maior tem 10.154 bytes; quatro arquivos de domínio passam de 59 KB |
| Índice | 10.679 bytes; 54 linhas de domínio, média de 163 bytes, máximo de 370 (medido). Sem paths de código. O topo manda ler arquivo grande por Grep |
| Status | `status.md` (estado, 41.776 bytes) e `status-historico.md` (121.724). Sem teto: foi cortado para 28 KB em 2026-12-21 e voltou a 41 KB em três dias |
| Hooks | Nenhum `.claude/settings.json` versionado |
| Medição do fixo | Não há registro nem script |

Leitura de quem escreveu: o que tem teste lá está em dia, e o que é convenção foi ultrapassado.
É o argumento para o teto em bytes com falha no CI (OC10).

## Documentação do Claude Code

Consultada em 2026-12-24, em `code.claude.com/docs`.

| Afirmação usada nesta SPEC | Página |
|---|---|
| Rule sem `paths:` carrega em toda sessão. Rule com `paths:` carrega quando Read, Write ou Edit tocam um arquivo que casa | `en/memory.md` |
| `paths:` aceita lista YAML ou texto separado por vírgula, globs e chaves `{a,b}` | `en/memory.md` |
| O arquivo importado com `@` carrega inteiro em toda sessão; até quatro saltos. Recomendação de manter cada `CLAUDE.md` abaixo de 200 linhas | `en/memory.md` |
| De cada skill, só nome e descrição ficam sempre no contexto; o corpo entra ao ser chamada e fica. A listagem tem orçamento de 1% da janela e corta descrição acima de 1.536 caracteres | `en/skills.md` |
| Skill aceita `paths:` e `disable-model-invocation: true` | `en/skills.md` |
| Na compactação, o `CLAUDE.md` da raiz e as rules sem `paths:` são relidos do disco; rules com `paths:` voltam sob demanda | `en/context-window.md` |
| Hooks ficam em `.claude/settings.json`; existem `SessionStart`, `PreCompact`, `InstructionsLoaded`, entre outros | `en/hooks.md` |
| `/context all` detalha por item, com os arquivos de memória. Saída de máquina: não encontrada | `en/context-window.md`, `en/commands.md` |
| O Claude Code lê `AGENTS.md` só quando não há `CLAUDE.md`; com os dois, a recomendação é `@AGENTS.md` dentro do `CLAUDE.md` | `en/memory.md` |
| A memória automática fica em `~/.claude/projects/<projeto>/memory/`, fora do repositório; as primeiras 200 linhas ou 25 KB do `MEMORY.md` carregam em toda sessão | `en/memory.md` |
| Subagente carrega `CLAUDE.md` e rules no próprio contexto; os embutidos de busca e de plano pulam o `CLAUDE.md` | `en/sub-agents.md` |

**Não encontrado na documentação:** instrução de compactação dentro do `CLAUDE.md`; se uma rule
com `paths:` fica no contexto até o fim da sessão; o efeito de `description:` no frontmatter de
uma rule. **Não lido:** a página de referência de configurações que a página de skills cita.

## O que desta parte entra em código

Nada. Nenhum arquivo de terceiro é copiado, e os dois scripts desta SPEC são escritos do zero.
