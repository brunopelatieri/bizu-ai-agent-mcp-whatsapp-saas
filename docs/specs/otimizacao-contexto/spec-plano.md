# SPEC, parte 4: plano em fases, provas e modelo recomendado

- **Índice:** `spec.md`.
- Nenhuma fase escreve código de produto. São dois scripts, os testes deles e edição de
  documentação. Cada fase termina com `npm run lint`, `npm run typecheck`, `npm test` e
  `npm run build`, e, a partir da CT1, com `npm run context:check`.

## Ordem em relação aos itens 1 a 3

| Grupo | Fases | Depende do código dos itens 1 a 3? |
|---|---|---|
| **Pode ser feito já** | CT0 a CT6 | Não |
| **Uma por item** | CT-M1, CT-M2, CT-M3 | Sim: cada uma roda quando o item dela termina |
| **Fecho** | CT-F | Sim: depois da CT-M3 |

Decidido pelo proprietário (PX2): CT1 a CT6 antes da primeira fase com código dos itens 1 a 3
(M1a, AC1, AG1, KB1). Motivos: a CT4 edita as rules `api-hono` e `auth`, que a spec do MCP também vai
ajustar; a CT5 divide o `status.md`, que toda fase atualiza. Fazer depois é resolver conflito
em arquivo de regra. Os inventários M0, AC0, AG0 e KB0 não criam rule nem código de produto e
podem correr em paralelo.

Se essa ordem um dia precisar ceder, a mudança é decisão nova do proprietário, e o mínimo que
precisa estar pronto é CT1 (medidor) e CT3 (sincronia): com as duas, as rules novas já nascem
conferidas e em fonte única.

## Fases

O modelo de cada fase é sugestão, pela régua de `ai-engineering.md`: o mais leve que resolve.

| Fase | Nome | Depende de | Entrega | O que prova | LLM |
|---|---|---|---|---|---|
| CT0 | **Aprovação** | – | **Feita em 2026-12-24.** QX1 a QX8 respondidas (PX1 a PX8, sem mudança no desenho) e PRD e SPEC aprovados pelo proprietário | PRD e SPEC marcados como aprovados | Nenhum: é decisão do proprietário |
| CT1 | **Medidor** | CT0 | `docs/context/orcamento.json` com todos os tetos em `aviso`, menos T2 e T8, que já são cumpridos e nascem em `falha`; `scripts/context-budget.mjs` e `.d.mts`; `src/lib/contexto/context-budget.test.ts`; `context:budget` e `context:check` no `package.json`; a linha no CI; a skill `context-budget` em três passos; `docs/context/contexto-medicoes.md` com a linha de base | Os testes de `spec-orcamento.md`; o relatório bate com a linha de base desta SPEC, mais os 139 bytes da linha no índice e os 978 do item no `status.md`; primeira calibração com `/context all`, anotada | Sonnet: script pequeno com casos de borda (import recursivo, glob, CRLF) |
| CT2 | **Corte do fixo** | CT1 | `INDEX.md` com as linhas de `spec-formatos.md` (X1, X2); `CLAUDE.md` (X3 a X5); skills no formato novo, com `ctx-inbox` encurtada e `ctx-cadastro` nova; `ai-engineering.md` (régua, ponteiro para o `orcamento.json`, OC15); `core.md` (níveis de contexto; `/convite/:id` em "Arquitetura"); `README.md` (lista de skills); T1, T3, T4 e T9 passam a `falha` | Fixo de até 12.000 bytes (esperado: cerca de 9.600); **prova de roteamento** (abaixo); cada termo tirado do índice achado no arquivo de domínio apontado | Sonnet para os cortes: decidir a palavra que fica na linha é julgamento. Haiku roda a prova: quem tem de se achar com o índice é o modelo mais leve |
| CT3 | **Fonte única das rules** | CT1 | `description:` em cada rule de `.claude/rules/` (o texto que já está no `.mdc`); `scripts/rules-sync.mjs`, `.d.mts` e teste; `rules:sync` e `rules:check`; a linha no CI; `.cursor/rules/*.mdc` regenerados; `CLAUDE.md` ("Regra de contexto vivo"), `core.md` ("Quando Atualizar Contexto"), `ai-context-governance.mdc`, `README.md`, `CONTRIBUTING.md`, `.github/pull_request_template.md` e `atualizar-template.md` sem "em par": rule se edita em `.claude/rules/` e o `.mdc` se gera | `rules:check` passa; o diff do corpo de cada `.mdc` regenerado foi lido, e cada diferença em relação ao que estava à mão tem decisão anotada no commit; uma rule com `description:` carrega no Claude Code ao abrir um arquivo coberto (conferido com `/context all`) | Haiku para copiar as descrições (mecânico); Sonnet para o script |
| CT4 | **Dieta das rules** | CT3 | As cinco rules acima do teto no formato novo (X7); `paths:` com um dono (X8, X9); o que saiu das rules presente no arquivo de domínio; T5, T6, T7 e T18 passam a `falha` | `context:check` com T5 a T7 e T18 em `falha`; tabela de destinos de cada frase no commit, uma rule por commit; **releitura por modelo diferente** das rules `auth`, `inbox`, `banco-drizzle` e `api-hono`, com a pergunta: "toda proibição da rule antiga está na rule nova ou no arquivo de domínio, e onde?" | Sonnet escreve; Opus relê as quatro. Uma restrição de segurança perdida custa mais que a releitura |
| CT5 | **Sob demanda** | CT1 | `status.md` até 15.000 bytes e `status-historico.md` (X10); "Mapa do arquivo" em `tech/28`, `tech/30` (X11) e no `status-historico.md`, que nasce acima de 30.000 bytes; `core.md` sem repetir o `CLAUDE.md` (X12) e com o passo 5 trocando "~300 linhas" pelo mapa; linha do índice do `status.md` citando o histórico; T10 e T11 passam a `falha` | `context:check`; nenhuma frase do `status.md` atual some: ou fica, ou está no histórico (conferido por `git diff --stat` e busca das datas e ids de fase) | Sonnet para o `status.md` (decidir o que é estado e o que é história); Haiku para os mapas, com conferência de que toda seção do arquivo aparece no mapa |
| CT6 | **Modelos e projetos derivados** | CT2, CT3 | `docs/specs/_templates/spec.md` ("Atualização de contexto" com rule só em `.claude/rules/`, `rules:sync` e `context:check`); `receitas.md` ("domínio novo"); `ai-engineering.md` ("Adaptar para um novo projeto"); `atualizar-template.md` (três conflitos e os dois comandos na lista de verificação); `tech/04-scripts.md`, `tech/15-qualidade.md` e `README.md` (os quatro comandos); `CHANGELOG.md`; a rule do Cursor da PX5, com a origem e a licença do texto conferidas antes de reescrever | Roteiro manual do derivado (abaixo) | Haiku ou Sonnet: edição guiada por esta SPEC |
| CT-M1 | **Medição do item 1** | Fim das fases M do MCP | Linha em `contexto-medicoes.md`; o peso do `tools/list` por conjunto, copiado do teste do núcleo; o teste que compara a constante da régua | Fixo dentro de T1; rules `mcp` e `ferramentas` dentro de T5 e T6; se algo estourou, decisão anotada na linha | Haiku roda e anota; Sonnet só se houver decisão |
| CT-M2 | **Medição do item 2** | Fim das fases AC do chat | Linha no registro; tamanho das instruções fixas e das ferramentas por pedido | Idem, com `ia-modelos` e `ai-chat` | Idem |
| CT-M3 | **Medição do item 3** | Fim das fases AG, KB e EV | Linha no registro; o peso de contexto de cada agente do catálogo e de cada modelo da plataforma, lido no playground | Idem, com `agentes`, `conhecimento` e `ajuste-agentes` | Idem |
| CT-F | **Ajuste final** | CT-M3 | Tetos revistos com as quatro medições; constante da régua corrigida se a calibração pedir; a pergunta adiada pela PX6 decidida (`AGENTS.md` como fonte única, depois de conferir se o Cursor o lê); PRD e SPEC marcados como entregues; o que continua valendo desta SPEC já está em `ai-engineering.md` e no `orcamento.json` | Cada teto alterado tem `motivo` novo e linha no registro; `context:check` passa sem nenhum teto em `aviso` que devesse ser `falha` | Sonnet. Opus só se um teto estourou e a saída for mudar a moradia de alguma informação |

**Ordem recomendada:** CT0, CT1, CT3, CT2, CT4, CT5, CT6. A CT3 vem antes da CT2 porque é a
menor e destrava a regra "rule só em `.claude/rules/`" para tudo o que vier depois.

## Prova de roteamento (CT2)

O risco do corte do índice é o agente abrir o arquivo errado. A prova mede isso antes e depois.

- **Como:** uma sessão nova, no modelo mais leve, recebe o texto do `INDEX.md` em teste e a
  lista abaixo, e responde, para cada tarefa, qual arquivo abriria primeiro. Ela pode usar Grep
  em `docs/context/`, como o índice novo manda.
- **Isolamento:** a sessão roda em uma pasta temporária fora do repositório, com uma cópia de
  `docs/context/` e sem `CLAUDE.md`. Dentro do repositório ela carregaria o `CLAUDE.md` e o
  `INDEX.md` do disco, e as duas rodadas veriam o mesmo índice.
- **Controle:** a mesma prova com o `INDEX.md` de antes do corte. O número do índice novo se
  compara com o do antigo, não com 15.
- **Aceite:** 14 de 15 com o índice novo (PX8), e não menos que o índice antigo.
- **Onde fica:** a lista e os dois resultados vão para
  `docs/specs/otimizacao-contexto/prova-roteamento.md`, criado na CT2.

| # | Tarefa | Arquivo esperado |
|---|---|---|
| 1 | Mudar o prazo do link de verificação de telefone | `tech/28-crm-cadastro.md` |
| 2 | A mensagem nova não aparece em tempo real no atendimento | `tech/30-caixa-de-entrada.md` |
| 3 | Acrescentar uma coluna a uma tabela de tenant | `tech/07-banco-drizzle.md` (ou `receitas.md`) |
| 4 | Trocar o texto do e-mail de convite | `tech/19-email.md` |
| 5 | A importação de clientes recusa uma planilha grande | `tech/28-crm-cadastro.md` ("Importação de clientes") |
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

As respostas esperadas foram tiradas do `INDEX.md` de hoje. Não foram conferidas contra o
conteúdo de cada arquivo de domínio; a CT2 confere antes de rodar.

## Roteiro manual

1. `npm run context:budget` em uma árvore limpa: o relatório lista fixo, rules, carga por
   arquivo, índice, sob demanda e Cursor, com o teto ao lado de cada medida.
2. Levar uma linha do `INDEX.md` a mais de 200 bytes: `npm run context:check` falha e aponta a
   linha. Desfazer.
3. Editar uma rule em `.claude/rules/`: `npm run rules:check` falha; `npm run rules:sync`
   resolve, e o `.mdc` muda no diff.
4. Editar um `.mdc` gerado à mão: `npm run rules:check` falha e diz que a fonte é a outra.
5. Criar uma rule com `paths:` para uma pasta que não existe: `context:check` aponta o glob.
6. Sessão nova no Claude Code: `/context all` mostra `CLAUDE.md` e `INDEX.md` nos arquivos de
   memória; abrir `src/api/inbox.ts` faz entrar as rules `api-hono` e `inbox`, e nenhuma outra.
7. **Derivado:** em uma cópia do repositório, apagar o código de um domínio que o projeto não
   usa (por exemplo `src/components/landing/`), rodar `npm run context:check` e ver a entrada
   de `paths:` da rule `site-publico` apontada. Depois, trocar um teto e o `motivo` no
   `orcamento.json` e ver o relatório usar o número novo.
8. Apagar os scripts, `src/lib/contexto/`, o `orcamento.json`, o `contexto-medicoes.md`, a skill
   `context-budget`, o ponteiro no `ai-engineering.md`, as quatro linhas do
   `package.json` e as duas do CI: `npm run lint`, `typecheck`, `test` e `build` passam.

## O que não entra em fase nenhuma

- Reescrever `tech/28` e `tech/30` em arquivos menores. A CT5 põe o mapa; dividir fica como
  recomendação (T16), para quando a próxima feature mexer neles.
- Qualquer hook, agente ou comando novo (OC13).
- Encolher as specs dos itens 1 a 3. Elas são lidas por parte, pelo índice de cada uma.
