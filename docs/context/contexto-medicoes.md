# Medições de contexto

Uma linha por medição (OC16 de `docs/specs/otimizacao-contexto/`). Os tetos moram em
`orcamento.json`, e **teto só muda junto com uma linha nova aqui**. Este arquivo não é carregado
por padrão.

Como medir: `npm run context:budget` dá os bytes (UTF-8, fim de linha LF); `/context all`, numa
sessão nova, dá os tokens reais. Os momentos de medição estão em `spec-orcamento.md`.

| Data | Commit | Momento | Fixo | Maior rule (corpo) | Maior carga | `INDEX.md` | `status.md` | Tokens reais do fixo (`/context`) | Peso de produto | Decisão |
|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-24 | `9fd57c4` | Linha de base | 17.630 | 11.925 | 19.702 | 11.620 | 45.228 | não medido | não existe | – |
| 2026-12-24 | CT1, sobre `7efa583` | CT1: o medidor | 17.769 | 11.925 | 19.702 | 11.759 | 46.911 | 8.100 (sem as skills) | não existe | Todo teto em `aviso`, menos T2 e T8. A régua de 3,5 fica para a CT-F |
| 2026-12-24 | CT3, sobre `d847db7` | CT3: fonte única das rules | 17.811 | 11.925 | 19.852 | 11.755 | 48.258 | 8.100 (sem as skills) | não existe | Nenhum teto mudou |
| 2026-12-24 | CT2, sobre `47b9274` | CT2: corte do fixo | 10.470 | 11.925 | 19.852 | 4.437 | 48.897 | 4.400 (sem as skills) | não existe | T1, T3, T4 e T9 passam a `falha` |
| 2026-12-24 | CT4, sobre `67b17b8` | CT4: dieta das rules | 10.470 | 3.978 | 8.230 | 4.437 | 49.815 | não medido (o fixo não mudou) | não existe | T5, T6, T7 e T18 passam a `falha`. `inbox` e `auth` divididas: rules novas `telefone` e `inbox-tela` |
| 2026-12-24 | CT5, sobre `a64ee4a` | CT5: o que é carregado sob demanda | 10.519 | 3.978 | 8.230 | 4.486 | 10.881 | 4.400 (sem as skills) | não existe | T10 e T11 passam a `falha` |
| 2026-12-24 | CT6, sobre `f1f7b60` | CT6: modelos e projetos derivados | 10.541 | 3.978 | 8.230 | 4.508 | 10.945 | 4.400 (sem as skills) | não existe | Nenhum teto mudou. T17 passa a ser cumprido e segue em `aviso`, o modo final dele |

## O que mudou da CT5 para a CT6

- **Só no Cursor, −1.625 bytes (4.449 → 2.824):** a `karpathy-guidelines.mdc` foi de 2.638 para
  1.013, condensada em português (PX5).
- **Fixo, +22 bytes (10.519 → 10.541):** a linha das receitas no `INDEX.md` cita o domínio de
  contexto.
- **`status.md`, +64 bytes:** o fecho da CT6.
- **Sob demanda:** `status-historico.md` chegou a 56.344 bytes, perto do aviso T16 (60.000).

## O que mudou da CT4 para a CT5

- **`status.md`, −38.934 bytes (49.815 → 10.881):** ficou o estado; o relato foi para
  `status-historico.md` (55.341 bytes), que ninguém carrega por padrão.
- **Mapa do arquivo:** nos três arquivos acima de 30.000 bytes. `tech/28` cresceu 2.755 bytes
  (71.610) e `tech/30`, 2.970 (84.982). Os dois seguem no aviso T16: dividir não é desta fase.
- **`core.md`, −727 bytes (5.172 → 4.445):** deixou de repetir o `CLAUDE.md`.
- **Fixo, +49 bytes (10.470 → 10.519):** a linha do `status.md` no `INDEX.md` cita o histórico.

## O que mudou da CT2 para a CT4

- **Rules:** a maior (corpo) caiu de 11.925 para 3.978; o total das rules, de 53.701 para 37.712.
  São 13 rules (mais duas: `telefone` e `inbox-tela`, divisão prevista em `spec-orcamento.md`,
  "Quando estoura", passo 2).
- **Carga por arquivo:** a maior caiu de 19.852 (`banco-drizzle` e `inbox`) para 8.230
  (`api-hono` e `auth`, `src/api/auth-ext.ts`). Nenhum arquivo passa de 9.000 (eram 141).
- **Um dono por arquivo:** arquivos com duas rules de domínio, de 26 para zero; o glob morto saiu.
- **Cobertura:** nenhum arquivo ficou sem rule; 23 ganharam a primeira (`src/lib/phone/`,
  `src/lib/emoji/`, `inbox-page.tsx` e `team-customer*.ts`).
- **`status.md`, +918 bytes:** o registro da CT4 (e linhas já somadas desde a CT2).

## O que mudou da linha de base para a CT1

- **Fixo e `INDEX.md`, +139 bytes:** a linha da otimização de contexto no índice (`92c2669`).
- **`status.md`, +1.683 bytes:** o item da otimização de contexto (+978, `92c2669`), o fecho das
  perguntas e a aprovação dos PRD e SPEC (+293, de `09ec617` a `7efa583`) e o registro da CT1
  (+412).
- **Rules, carga por arquivo, skills e Cursor:** sem mudança.

## O que mudou da CT1 para a CT3

- **Fixo, +42 bytes:** o `CLAUDE.md` cresceu 46 (a rule se edita em um lugar só) e o
  `INDEX.md` encolheu 4 (a linha deste item deixou de dizer "sem código").
- **Carga por arquivo, +150 bytes na maior:** a `description:` das rules soma 736 bytes às onze.
  O corpo não mudou. O Claude Code entrega só o corpo da rule (conferido no registro de uma
  sessão que leu `src/api/inbox.ts`), então esses bytes entram na conta do medidor e não no
  contexto.
- **`status.md`, +1.347 bytes:** os registros dos inventários M0, AC0 e KB0 (+963) e o da CT3
  (+384).
- **Só no Cursor:** +49 bytes na rule de governança.

## O que mudou da CT3 para a CT2

- **Fixo, −7.341 bytes (17.811 → 10.470):**
  - `INDEX.md`, −7.318 (11.755 → 4.437): 15 linhas longas viraram 13 (X1) e o cabeçalho ganhou a
    frase do Grep (X2). Depois entraram as fases M0 e AC0 nas linhas do MCP e do chat e "em que
    fase está um programa" na linha do `status.md` (a prova de roteamento pediu).
  - `CLAUDE.md`, −209 (5.139 → 4.930): sem as três listas de rotas (X3), com o fluxo de trabalho
    encurtado (X4) e a feature em andamento trocada pelo ponteiro do `status.md` (X5). Do ganho,
    a frase do "Impacto no MCP" devolveu cerca de 480 bytes.
  - Skills, +186 (917 → 1.103): a `ctx-cadastro` nova e as descrições no formato "Use ao planejar
    mudança em...". A maior tem 118 bytes (a da `ctx-inbox` tinha 184).
- **Carga por arquivo:** a rule `canais` ganhou um item (a restrição de log que só existia na
  skill). A maior carga não mudou.
- **Projeção da spec:** cerca de 9.600. A diferença de cerca de 870 é o texto do MCP, as duas
  fases de inventário no índice e as descrições de skill mais longas.

## Calibração

| Data | Claude Code | Modelo | Arquivo | Bytes | Tokens | Bytes por token |
|---|---|---|---|---|---|---|
| 2026-12-24 | 2.1.355 | `claude-sonnet-5-6` | `CLAUDE.md` | 5.093 | 2.300 | 2,21 |
| 2026-12-24 | 2.1.355 | `claude-sonnet-5-6` | `docs/context/INDEX.md` | 11.759 | 5.800 | 2,03 |
| 2026-12-24 | 2.1.355 | `claude-sonnet-5-6` | os dois | 16.852 | 8.100 | **2,08** |
| 2026-12-24 (CT3) | 2.1.355 | `claude-sonnet-5-6` | os dois | 16.894 | 8.100 | **2,09** |
| 2026-12-24 (CT2) | 2.1.355 | `claude-sonnet-5-6` | os dois | 9.367 | 4.400 | **2,13** |
| 2026-12-24 (CT5) | 2.1.355 | `claude-sonnet-5-6` | os dois | 9.416 | 4.400 | **2,14** |
| 2026-12-24 (CT6) | 2.1.355 | `claude-sonnet-5-6` | os dois | 9.438 | 4.400 | **2,15** |

A razão ficou 41% abaixo da régua de 3,5: os tokens que o relatório estima são cerca de 60% dos
reais. Pela `spec-orcamento.md`, afastamento maior que 20% faz a CT-F corrigir a constante
(`bytesPorToken`). Os tetos são em bytes e não mudam.

O `/context` arredonda para centenas de tokens (o total pode estar entre 8.000 e 8.200, ou seja,
de 2,06 a 2,11). A medição foi feita sem interface, na raiz do repositório:

```powershell
claude -p "/context all"
```

No Git Bash o argumento que começa com `/` vira caminho de arquivo: use antes
`MSYS_NO_PATHCONV=1`. Numa sessão interativa nova, o comando é `/context all`, e os números estão
na seção "Memory Files" (só `CLAUDE.md` e `INDEX.md` entram na conta).
