# Prova de roteamento (CT2)

- **Desenho:** `spec-plano.md`, "Prova de roteamento". Rodada em 2026-12-24.
- **Modelo:** `claude-haiku-5-5`, Claude Code 2.1.355, `claude -p`, sessão nova por rodada, em uma
  pasta fora do repositório.
- **Entrada:** o texto do `CLAUDE.md` e do `INDEX.md` da variante, mais as 15 tarefas. O pedido:
  o arquivo que abriria primeiro, um por tarefa.
- **Diferença para a spec:** o modelo recebeu também o `CLAUDE.md` e **não** teve ferramenta
  nenhuma (nem Grep). É mais estrito: mede só o que está no texto.
- **Aceite:** 14 de 15 com o índice novo (PX8), e não menos que o antigo. **Passou.**

## Tarefas e gabarito

| # | Tarefa | Arquivo esperado |
|---|---|---|
| 1 | Mudar o prazo do link de verificação de telefone | `tech/28-crm-cadastro.md` |
| 2 | A mensagem nova não aparece em tempo real no atendimento | `tech/30-caixa-de-entrada.md` |
| 3 | Acrescentar uma coluna a uma tabela de tenant | `tech/07-banco-drizzle.md` (ou `receitas.md`) |
| 4 | Trocar o texto do e-mail de convite | `tech/19-email.md` |
| 5 | A importação de clientes recusa uma planilha grande | `tech/28-crm-cadastro.md` |
| 6 | Criar um limite novo por plano | `tech/23-billing-planos.md` |
| 7 | O webhook da Cloud API responde 401 | `tech/29-canais-whatsapp.md` |
| 8 | Marcar um pagamento manual no `/admin` | `tech/24-billing-cobranca.md` |
| 9 | Exigir 2FA de todos de uma organização | `tech/26-seguranca.md` |
| 10 | A limpeza apagou uma mensagem favorita | `tech/30-caixa-de-entrada.md` (ou a spec de pré-produção, "Bloco R") |
| 11 | Subir o sistema em uma VPS com Caddy | `infra-deploy.md` (ou `tech/14-deploy.md`) |
| 12 | A exportação da LGPD não traz a foto do perfil | `tech/27-lgpd-arquivos.md` |
| 13 | Convidar um membro com papel personalizado | `tech/21-tenant-rbac.md` |
| 14 | O magic link do portal não chega | `tech/25-portal-clientes.md` |
| 15 | Em que fase está o servidor MCP | `status.md` (ou `docs/specs/mcp/spec-plano.md`) |

Antes de rodar, conferiu-se por busca que cada arquivo esperado trata do assunto da tarefa. O
gabarito e as tarefas não mudaram depois. Na correção vale o arquivo apontado: em uma rodada o
modelo prefixou `docs/context/` a um caminho de `docs/specs/`, e isso contou como acerto.

## Resultado

"Antes" é o `CLAUDE.md` e o `INDEX.md` do commit `47b9274`.

| Variante | Rodadas | Placar | Erros |
|---|---|---|---|
| Antes, primeira leva | 3 | 15, 15, 15 | – |
| Novo, primeira versão | 3 | 14, 14, 14 | tarefa 15 nas três: abriu `docs/specs/mcp/spec.md` |
| Antes, segunda leva | 3 | 15, 15, 14 | tarefa 1 em uma: abriu a spec de pré-produção |
| **Novo, versão entregue** | 3 | **15, 15, 14** | tarefa 1 em uma: abriu `tech/08-auth.md` |

- A primeira versão do índice novo perdia para o antigo na tarefa 15, porque a linha do MCP
  deixou de citar o `spec-plano.md`. A correção foi na linha do `status.md`, que passou a dizer
  "em que fase está um programa (MCP, chat, agentes)": o dono do estado é o `status.md`.
- Na terceira rodada da versão entregue, a tarefa 3 abriu `receitas.md`, que o gabarito aceita.
- Para observar: a tarefa 1 pode cair na linha de login, que fala em "verificação de e-mail".
  Se voltar a acontecer, a linha do cadastro passa a dizer "link de verificação".

## Repetição na CT5

A CT5 mudou a linha do `status.md` no `INDEX.md`. Mesmas tarefas, gabarito, modelo e desenho,
em 2026-12-24; "antes" é o `CLAUDE.md` e o `INDEX.md` do commit `a64ee4a`. **Passou.**

| Variante | Rodadas | Placar | Erros |
|---|---|---|---|
| Antes | 3 | 15, 15, 15 | – |
| Novo (CT5) | 3 | 15, 15, 15 | – |
