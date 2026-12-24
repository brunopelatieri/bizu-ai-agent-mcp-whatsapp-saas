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

## Calibração

| Data | Claude Code | Modelo | Arquivo | Bytes | Tokens | Bytes por token |
|---|---|---|---|---|---|---|
| 2026-12-24 | 2.1.355 | `claude-sonnet-5-6` | `CLAUDE.md` | 5.093 | 2.300 | 2,21 |
| 2026-12-24 | 2.1.355 | `claude-sonnet-5-6` | `docs/context/INDEX.md` | 11.759 | 5.800 | 2,03 |
| 2026-12-24 | 2.1.355 | `claude-sonnet-5-6` | os dois | 16.852 | 8.100 | **2,08** |
| 2026-12-24 (CT3) | 2.1.355 | `claude-sonnet-5-6` | os dois | 16.894 | 8.100 | **2,09** |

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
