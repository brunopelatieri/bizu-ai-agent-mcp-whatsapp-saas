# PRD: Otimização de contexto do Bizu (orçamento, formatos e medição)

- **Status:** aguardando aprovação do proprietário. Perguntas QX1 a QX8 fechadas em 2026-12-24
  (decisões PX1 a PX8); nenhuma pergunta em aberto
- **Autor:** Bruno Pelatieri, com Claude
- **Data:** 2026-12-24
- **SPEC relacionada:** `docs/specs/otimizacao-contexto/spec.md`
- **Programa:** item 4 de 4. O item 1 é o servidor MCP (`docs/specs/mcp/`), o item 2 é o
  assistente de chat nativo (`docs/specs/assistant-chat/`) e o item 3 são os agentes
  (`docs/specs/agentes/`). Por decisão do proprietário de 2026-12-24, este item é escrito
  **antes** da implementação dos outros três: as rules, skills e arquivos de contexto deles já
  nascem no formato novo.

> Este PRD trata do contexto que o **agente de código** carrega ao trabalhar no repositório
> (`CLAUDE.md`, índice, rules, skills, arquivos de domínio). O contexto que o **produto** envia
> ao modelo em produção (lista de ferramentas, instruções do chat, agente) tem teto nas specs
> dos itens 1 a 3; aqui ele só é medido com a mesma régua e registrado.

## Problema

O método do projeto diz "mantenha enxuta a janela de contexto" e fixa uma meta: abaixo de
~3 mil tokens carregados em toda sessão (`docs/context/ai-engineering.md`). A medição de
2026-12-24, no commit `9fd57c4`, mostra que a meta não é cumprida e que ninguém percebe quando
ela estoura:

- **O fixo está 47% acima da meta.** `CLAUDE.md`, o `INDEX.md` que ele importa e as descrições
  das skills somam 17.630 bytes. A meta, na unidade em que foi escrita (bytes ÷ 4), são 12.000.
- **O índice virou inventário.** O `INDEX.md` tem 11.620 bytes, dois terços do fixo. Dez das 38
  linhas concentram 72% do peso: listam funções, tabelas e variáveis, e a maior tem 1.464 bytes.
  O próprio cabeçalho do índice diz que esses nomes ficam nas rules e nos arquivos de domínio.
- **O limite está em linhas, e o custo, em bytes.** A regra é "rule de até 40 linhas". A rule
  da caixa de entrada tem 27 linhas de corpo e 11.925 bytes: uma linha chega a 1.563 bytes.
- **Uma tarefa comum carrega várias rules inteiras.** Abrir `src/api/inbox.ts` carrega as rules
  `api-hono` e `inbox`: 18.970 bytes, mais que todo o contexto fixo. São 195 arquivos
  versionados em que as rules carregadas passam de 8.000 bytes.
- **Ninguém mede.** A skill `context-budget` pede ao modelo para somar bytes à mão. Não há
  script nem etapa no CI. No NexWei, que usa o mesmo método, o que tem teste (a sincronia das
  rules) está em dia, e o que é só convenção foi ultrapassado: 16 das 49 rules passam do limite
  que o próprio projeto declara.
- **Os dois editores já divergem.** `.claude/rules/` e `.cursor/rules/` são mantidos à mão, "em
  par". O Cursor tem duas rules sempre carregadas (4.400 bytes) que o Claude Code nunca recebe,
  e duas rules têm entrada de `paths:` que não casa com arquivo nenhum.
- **O que carrega sob demanda também pesa.** Ler `tech/30-caixa-de-entrada.md` inteiro são
  81 KB, perto de 23 mil tokens. O `status.md`, aberto no começo de quase toda sessão de
  feature, tem 45 KB, a maior parte narrativa de fases já concluídas.

O custo cresce agora. Os itens 1 a 3 são dezenas de fases, e toda sessão de cada fase paga o
fixo. Cada subagente paga de novo: segundo a documentação do Claude Code, ele carrega
`CLAUDE.md` e as rules no próprio contexto. As três specs preveem pelo menos cinco rules, quatro
skills, cinco arquivos de domínio e seis regras novas no `CLAUDE.md`, todas "no orçamento de
`ai-engineering.md`", que hoje não é medido nem cumprido.

## Objetivo e métricas

**Objetivo:** o contexto do agente de código passa a ter um orçamento em bytes, com motivo para
cada número, um lugar para cada informação, um formato para rule e skill, e uma medição que
roda sozinha e reprova o que estoura. Tudo simples de entender, de ajustar e de remover por
quem deriva o template, e sem depender do ECC.

| Métrica | Hoje (`9fd57c4`) | Meta | Como medir |
|---|---|---|---|
| Contexto fixo (toda sessão) | 17.630 bytes | Até 12.000 bytes | `npm run context:check` |
| Maior linha do `INDEX.md` | 1.464 bytes | Até 200 bytes | Idem |
| Maior rule (corpo) | 11.925 bytes | Até 4.000 bytes | Idem |
| Maior carga de rules ao abrir um arquivo | 19.702 bytes | Até 9.000 bytes | Idem, sobre os arquivos versionados |
| Entrada de `paths:` que não casa com arquivo | 1 | 0 | Idem |
| Arquivo que casa com mais de uma rule de domínio | 26 | 0 | Idem |
| Diferença entre `.claude/rules/` e `.cursor/rules/` | Não medida | 0 | `npm run rules:check` |
| Teto sem conferência automática | Todos | Nenhum | Cada teto tem linha no `orcamento.json` e reprova no CI |
| Rule ou skill dos itens 1 a 3 fora do formato | Não se aplica | 0 | O mesmo check, nas fases deles |
| Agente leve acha o arquivo certo só com o índice novo | Não medido | 14 de 15 tarefas | Prova de roteamento (`spec-plano.md`) |

Os bytes são contados com fim de linha LF, que é o que o Git guarda. Em tokens, pela régua de
3,5 bytes por token: o fixo vai de cerca de 5.040 para no máximo 3.430.

## Usuários

| Usuário | Precisa de | Para |
|---|---|---|
| Quem desenvolve o Bizu com agente (hoje, o proprietário) | Sessões que começam leves e um aviso quando algo engorda | Gastar a janela com a tarefa, não com o mapa |
| Quem implementa os itens 1 a 3 | Formato e teto prontos para rule, skill e arquivo de domínio | Não reescrever depois |
| Quem deriva o template | Um arquivo de tetos para ajustar e um comando que confere | Adaptar ao próprio domínio sem herdar o método pela metade |
| Quem usa Cursor | As mesmas rules do Claude Code, sem manutenção em dobro | Não trabalhar com regra velha |

## Escopo

**Dentro:**

- Orçamento em bytes: teto do fixo, por rule, por skill, por linha do índice, da carga de rules
  por arquivo e dos arquivos lidos sob demanda. Cada número com o motivo.
- Onde cada informação mora, uma fonte por fato, com a lista dos cortes e o ganho estimado.
- Formato padrão de rule e de skill `ctx-*`, e o que as specs dos itens 1 a 3 ajustam.
- `.claude/rules/` como fonte única, com as rules do Cursor geradas e conferidas.
- Medidor: um script, dois comandos e uma etapa no CI.
- Medição registrada ao fim de cada item (MCP, chat, agentes) e ajuste final dos tetos.
- Como o projeto derivado herda e ajusta o orçamento.
- O que do ECC entra como ideia e o que fica de fora, com o motivo.

**Fora:**

- Código de produto. Nenhuma rota, tabela ou tela.
- Reescrever as specs dos itens 1 a 3. Só o trecho de costura delas muda.
- Os tetos do contexto de produção (peso da lista de ferramentas, instruções do chat, agente).
  São das specs deles; aqui entram a régua comum e o registro.
- Hooks ativos, memória de sessão própria, agentes e comandos de projeto.
- Conectores MCP e ajustes pessoais de quem desenvolve. Ficam fora do repositório.
- Outros editores além do Claude Code e do Cursor.

## Requisitos funcionais

| ID | Requisito | Prioridade |
|---|---|---|
| RF-01 | Um comando mostra, em bytes e em tokens estimados, o que carrega sempre, o que carrega por caminho e o que carrega sob demanda, e compara com os tetos | Must |
| RF-02 | Teto em modo de falha estourado reprova o CI e diz qual arquivo passou e por quanto | Must |
| RF-03 | Os tetos ficam em um arquivo só, cada um com o motivo. Mudar um teto é uma mudança visível nesse arquivo | Must |
| RF-04 | O `INDEX.md` tem uma linha curta por tarefa, sem lista de nomes de função, tabela ou variável. O agente acha o nome por busca nos arquivos de domínio | Must |
| RF-05 | Cada informação tem um dono. `CLAUDE.md`, índice, rule, skill, arquivo de domínio, spec e `status.md` não repetem o que é de outro | Must |
| RF-06 | Rule segue um formato: restrições do domínio, sempre com caminhos, com teto de tamanho. O detalhe fica no arquivo de domínio | Must |
| RF-07 | Um arquivo de código tem uma rule de domínio dona. A soma das rules que ele carrega tem teto e é medida | Must |
| RF-08 | Skill `ctx-*` existe só quando há leitura em ordem a indicar. Traz o roteiro de leitura, não as regras | Must |
| RF-09 | As rules do Cursor são geradas das do Claude Code. Diferença reprova o CI | Must |
| RF-10 | Arquivo de domínio grande tem um mapa no topo, para leitura por seção. O `status.md` guarda o estado atual, e a narrativa vai para um histórico | Should |
| RF-11 | Ao fim de cada item do programa há uma medição registrada, e ao fim dos três, um ajuste dos tetos com os dados | Must |
| RF-12 | O peso de contexto de um agente, mostrado no playground, usa a mesma régua do medidor | Should |
| RF-13 | O projeto derivado ajusta os tetos no mesmo arquivo e o check reprova a rule que aponta para código removido | Must |
| RF-14 | Nada depende do ECC. Tirar o medidor do projeto é apagar dois scripts com os testes, um arquivo de tetos, o registro de medições, a skill `context-budget`, quatro linhas do `package.json`, duas do CI e um ponteiro no `ai-engineering.md` | Must |

## Requisitos não funcionais

- **Simplicidade:** Node puro, sem dependência nova. Um desenvolvedor lê cada script de uma vez.
- **Determinismo:** a mesma árvore dá o mesmo número no Windows e no CI (bytes com LF).
- **Custo:** a medição roda fora do modelo. Medir não gasta contexto.
- **Segurança:** os scripts só leem arquivos versionados, não leem `.env*` e não usam rede.

## Critérios de aceite

- [ ] Dado o repositório no estado de hoje, quando rodo `npm run context:budget`, então vejo os
      números desta linha de base (ou os do commit corrente, com a diferença explicada).
- [ ] Dado um `INDEX.md` com uma linha de 250 bytes, quando rodo `npm run context:check`, então
      o comando falha e aponta a linha.
- [ ] Dada uma rule nova com 5.000 bytes de corpo, quando abro o PR, então o CI reprova.
- [ ] Dada uma rule editada só em `.claude/rules/`, quando rodo `npm run rules:check`, então o
      comando falha até eu rodar `npm run rules:sync`.
- [ ] Dado o índice cortado, quando um agente leve recebe as 15 tarefas da prova de roteamento,
      então ele indica o arquivo certo em pelo menos 14.
- [ ] Dada uma rule encolhida, quando comparo com a anterior, então toda restrição que saiu
      está no arquivo de domínio, com o lugar indicado.
- [ ] Dado o fim do item 1, do 2 e do 3, quando consulto o registro de medições, então há uma
      linha para cada um, e o fixo continua dentro do teto ou há decisão registrada.
- [ ] Dado um projeto derivado que apagou o código de um domínio, quando roda
      `npm run context:check`, então o comando aponta a entrada de `paths:` que ficou sem arquivo.

## Riscos e dependências

- **Cortar demais o índice e o agente abrir o arquivo errado.** Mitigação: a prova de
  roteamento roda antes e depois do corte, com o modelo mais leve.
- **Encolher uma rule e perder uma restrição de segurança.** Mitigação: nenhuma frase some sem
  destino indicado; as quatro rules mais sensíveis são relidas por modelo diferente.
- **O teto virar burocracia.** Mitigação: cada número tem motivo escrito, e subir um teto é
  permitido, desde que apareça no arquivo de tetos e no registro de medições.
- **A régua é estimativa.** O tokenizador real não foi consultado. Mitigação: os tetos são em
  bytes, e a estimativa é conferida com o `/context` do Claude Code a cada medição.
- **O Claude Code muda como carrega rules e skills.** O que esta spec afirma foi lido na
  documentação em 2026-12-24 (`spec-referencias.md`).
- **Dependência:** nenhuma externa. As fases dos itens 1 a 3 dependem deste item só para o
  formato das rules e skills delas.

## Decisões do proprietário

- **2026-12-24, a ordem:** o PRD e a SPEC deste item são escritos antes da implementação dos
  itens 1 a 3. O que só se mede com código fica previsto como medição ao fim de cada item, com
  ajuste final.
- **2026-12-24, as perguntas QX1 a QX8:** fechadas com a recomendação de quem escreveu. Viraram
  as decisões PX1 a PX8.

| # | Decisão | Onde está na SPEC |
|---|---|---|
| PX1 | Os tetos valem como propostos: fixo em 12.000 bytes, rule em 4.000, linha do índice em 200, `status.md` em 15.000, e os demais de `spec-orcamento.md`. São ponto de partida; o ajuste final (CT-F) os revê com as quatro medições | `spec-orcamento.md`, "Tetos" |
| PX2 | As fases CT1 a CT6 rodam antes da primeira fase com código dos itens 1 a 3. Os inventários M0, AC0, AG0 e KB0 não criam rule e podem correr em paralelo | `spec-plano.md`, "Ordem em relação aos itens 1 a 3" |
| PX3 | O template continua sem hook ativo e sem `.claude/settings.json` versionado | `spec.md`, OC13 |
| PX4 | Uma régua só, 3,5 bytes por token, também para documentação. O "bytes ÷ 4" sai do `ai-engineering.md` na CT2 | `spec.md`, OC1 |
| PX5 | A rule `karpathy-guidelines.mdc` do Cursor encolhe para até 1.200 bytes, em português, como exceção escrita à mão, com a origem registrada. A origem e a licença do texto continuam sem conferência; conferir é parte da CT6, antes de reescrever | `spec-formatos.md`, corte X13; `spec-plano.md`, CT6 |
| PX6 | O `CLAUDE.md` não é trocado por `AGENTS.md` agora. A pergunta volta no ajuste final (CT-F), depois de conferido se o Cursor lê `AGENTS.md` | `spec-plano.md`, CT-F |
| PX7 | As rules dos itens 1 a 3 seguem "uma rule por dono": sete (`mcp`, `ferramentas`, `ia-modelos`, `ai-chat`, `agentes`, `conhecimento`, `ajuste-agentes`), no lugar das cinco que as specs citavam | `spec-formatos.md`, "O que muda nas specs dos itens 1 a 3" |
| PX8 | A prova de roteamento aceita 14 acertos em 15, e não menos que o índice antigo | `spec-plano.md`, "Prova de roteamento" |

## Perguntas em aberto

Nenhuma. As oito perguntas do proprietário foram respondidas em 2026-12-24, todas com a
recomendação de quem escreveu (Claude):

| # | Pergunta | Resposta |
|---|---|---|
| QX1 | Os tetos propostos valem como estão? | Sim (PX1) |
| QX2 | As fases CT1 a CT6 rodam antes da primeira fase com código dos itens 1 a 3? | Sim (PX2) |
| QX3 | O template continua sem hook ativo e sem `.claude/settings.json` versionado? | Sim (PX3) |
| QX4 | A régua passa a ser uma só, 3,5 bytes por token, também para documentação? | Sim (PX4) |
| QX5 | A rule `karpathy-guidelines.mdc` do Cursor fica, encolhe ou sai? | Encolhe (PX5) |
| QX6 | Vale trocar o `CLAUDE.md` por um `AGENTS.md` como fonte única? | Não agora; volta na CT-F (PX6) |
| QX7 | As rules dos itens 1 a 3 seguem "uma rule por dono", sete no total? | Sim (PX7) |
| QX8 | A prova de roteamento aceita 14 acertos em 15? | Sim (PX8) |
