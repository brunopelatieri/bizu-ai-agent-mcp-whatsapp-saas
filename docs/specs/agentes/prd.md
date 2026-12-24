# PRD: Agentes do Bizu (agentes, sub-agentes, playground, base de conhecimento e ajuste por exemplos)

- **Status:** aprovado em 2026-12-24 pelo proprietário, com as decisões PA1 a PA17 e nenhuma
  pergunta em aberto
- **Autor:** Bruno Pelatieri, com Claude
- **Data:** 2026-12-24
- **SPEC relacionada:** `docs/specs/agentes/spec.md`
- **Programa:** item 3 de 4. O item 1 é o servidor MCP (`docs/specs/mcp/`), o item 2 é o
  assistente de chat nativo (`docs/specs/assistant-chat/`) e o item 4 é a atualização da
  otimização de contexto, em spec própria. Este item **reaproveita** o registro de ferramentas do
  item 1 e a camada de modelo do item 2. Não cria um segundo de nenhum dos dois.

## Problema

O Bizu vai ter um assistente de chat (item 2): uma pessoa pergunta, o modelo consulta e, com um
clique, altera. Isso resolve o pedido avulso. Não resolve o trabalho que se repete:

- Toda organização que quer "um assistente que faz X do meu jeito" teria de reescrever as mesmas
  instruções a cada conversa. Não existe onde guardar instruções, modelo, ferramentas e limites
  como uma coisa só, com versão e com teste antes de valer.
- O projeto derivado que quer pôr IA em um ponto do produto (resumir o cadastro, classificar a
  conversa que chegou, responder o cliente fora do horário) não tem caminho pronto. Cada
  desenvolvedor inventaria o seu laço de ferramentas, a sua medição de custo e a sua trava de
  permissão. É o problema que o MCP e o chat evitaram, repetido uma terceira vez.
- O modelo só sabe o que está no cadastro. Tabela de preços, política de troca, manual do
  produto: nada disso está ao alcance dele, e colar o texto nas instruções não escala.
- Não há como saber se uma mudança nas instruções melhorou ou piorou as respostas. Sem medida,
  todo ajuste é palpite.

Há ainda o fato novo, conferido na documentação de hoje: dos cinco provedores do projeto, nenhum
oferece mais treino de modelo por API (`spec-referencias.md`). O "fine-tuning" do pedido original
não pode ser entregue como treino. O que os próprios provedores recomendam no lugar é o que este
PRD entrega: exemplos aprovados nas instruções e avaliação.

## Objetivo e métricas

**Objetivo:** qualquer regra de negócio do Bizu, e de um projeto derivado, nasce podendo ter um
agente. Um agente é uma definição guardada (instruções, modelo, ferramentas, bases, sub-agentes
e limites) que roda com as permissões de uma pessoa, em quatro lugares: o playground, o chat, um
botão na tela e um gatilho sem ninguém presente. A avaliação em lote (fatia 3) roda os mesmos
agentes, sempre em simulação.

| Métrica | Hoje | Meta | Como medir |
|---|---|---|---|
| Tempo para um owner criar, testar e publicar um agente simples | Não existe | Menos de 10 minutos | Roteiro manual, passos 2 a 5 |
| Linhas de código para o desenvolvedor ligar um agente a um botão | Não existe | Um `defineAgent` e um componente | Receita em `docs/context/receitas.md` |
| Escrita feita por agente sem clique de pessoa e sem liberação do owner | Não se aplica | 0 | `tests/db/agent-autonomy.test.ts` |
| Trecho de base de conhecimento de outra organização devolvido em uma busca | Não se aplica | 0 | `tests/db/knowledge-isolation.test.ts` |
| Resposta automática enviada a contato diferente do que escreveu | Não se aplica | 0 | `tests/db/agent-reply.test.ts` |
| Gasto de uma execução acima do teto | Não se aplica | No máximo um passo além do teto | `tests/db/agent-budget.test.ts` |
| Mudança de instruções publicada sem avaliação rodada | Não se aplica | A tela avisa em 100% dos casos | Roteiro manual, passo 14 |

## Usuários e casos de uso

| Usuário | Precisa de | Para |
|---|---|---|
| Owner da organização | Ligar o recurso, definir o teto, liberar autonomia por ferramenta e ligar a resposta automática | Decidir o que a IA faz sozinha na organização dele |
| Quem monta agentes (owner, admin ou papel com a permissão) | Editor com rascunho, teste e publicação | Mudar o agente sem quebrar o que está valendo |
| Membro da equipe | Escolher um agente no chat e usar o botão de um agente em uma tela | Repetir um trabalho sem reescrever o pedido |
| Responsável por um agente automático | Ver o que o agente fez e decidir o que ficou pendente | Responder pelo que roda em nome dele |
| Cliente que escreve pelo WhatsApp | Uma resposta rápida, que diz ser de um assistente virtual e passa para uma pessoa quando não sabe | Ser atendido fora do horário |
| Dono da plataforma | Publicar modelos de agente, ver custo por organização e desligar tudo | Dar ponto de partida e controlar o gasto |
| Desenvolvedor do projeto derivado | Definir um agente em código e ligá-lo a uma rota, um job ou um evento | Entregar a regra de negócio dele com IA, sem reescrever a infraestrutura |

## Escopo

### Dentro

**Fatia 1: agentes** (módulo `agents`)

- Cadastro completo: criar, editar, duplicar, arquivar, restaurar e excluir.
- Rascunho, publicação e versões imutáveis; voltar a uma versão anterior.
- Três origens de agente: criado pela organização em `/app`; modelo publicado pela plataforma em
  `/admin`, que a organização copia; definido em código pelo desenvolvedor.
- Sub-agentes: um agente delega a outro, com profundidade e gasto limitados.
- Playground: testar o rascunho, trocar modelo e parâmetros, ver passos, ferramentas, tokens e
  custo, e comparar duas configurações lado a lado.
- Quatro modos de rodar (a avaliação em lote da fatia 3 é um quinto, interno): playground, chat (o agente vira uma opção no chat do item 2), ação na
  tela (um botão) e gatilho sem pessoa (agenda, evento e mensagem recebida).
- Agente sem pessoa: roda em nome de um responsável nomeado; toda escrita espera a decisão dele,
  salvo as ferramentas que o owner liberou.
- **Resposta automática no WhatsApp**, com travas (decisão PA3).
- Execuções registradas, com passos, custo e desfecho; parar uma execução.
- Limites por plano, teto de gasto por execução e por organização.

**Fatia 2: base de conhecimento** (módulo `knowledge`)

- Bases por organização, com documentos enviados (texto, PDF, CSV, JSON) ou digitados.
- Preparação em segundo plano: extrair o texto, dividir em trechos e gerar os vetores.
- Busca por significado, oferecida ao agente e ao chat como **ferramenta de leitura** do registro
  do item 1, com a fonte de cada trecho para citação.
- Trocar o modelo de vetores de uma base, com reprocessamento.
- Exclusão e exportação conforme a LGPD.

**Fatia 3: ajuste por exemplos e avaliação** (módulo `agent_tuning`)

- Exemplos aprovados por pessoa, que entram nas instruções do agente.
- Casos de teste por agente e avaliação em lote, sempre em simulação.
- Comparar o resultado de duas versões.
- Exportar os exemplos em JSONL, para quem quiser treinar um modelo fora do Bizu.

### Fora (não-objetivos)

- **Treino de modelo (fine-tuning) dentro do Bizu.** Nenhum dos cinco provedores oferece por API
  hoje (decisão PA7). Fica a exportação.
- Agente que inicia conversa no WhatsApp, envia modelo de mensagem, mídia ou e-mail. A resposta
  automática só responde, em texto, a quem escreveu.
- Resposta automática nos canais da plataforma (`/admin/atendimento`) e no portal.
- Agente para clientes dentro do portal: o portal continua com o assistente do item 2.
- Busca na web, execução de código e qualquer ferramenta executada pelo provedor (chat, C9).
- Fluxos visuais (arrastar caixas), ramificação condicional entre agentes e memória de longo
  prazo entre execuções.
- Base de conhecimento da plataforma, compartilhada entre organizações.
- Fontes por endereço da web, DOCX, planilha XLSX, áudio e imagem; leitura de PDF digitalizado
  (sem texto).
- Permissão de leitura por base: quem tem a permissão lê todas as bases da organização.
- Agente como servidor ou cliente de outro sistema de agentes (A2A, MCP de terceiros).
- Ferramentas novas de negócio: o agente usa as do registro. Ferramenta nova segue o paradigma
  do item 1 ("Impacto no MCP" na spec da feature).

## Requisitos funcionais

| ID | Requisito | Prioridade |
|---|---|---|
| RF-01 | A organização cria um agente com nome, descrição, instruções, modelo, ferramentas (por conjunto ou uma a uma), bases de conhecimento, sub-agentes e limites | Must |
| RF-02 | Toda mudança é feita em um rascunho; publicar cria uma versão numerada e imutável; a versão publicada segue valendo enquanto o rascunho muda | Must |
| RF-03 | A pessoa vê a lista de versões, o que mudou entre duas e pode copiar uma versão antiga para o rascunho | Must |
| RF-04 | A plataforma publica modelos de agente em `/admin`; a organização copia um modelo e a cópia é dela | Must (decisão PA6) |
| RF-05 | O desenvolvedor define um agente em código, e ele aparece na lista como "do sistema", sem edição na tela | Must (decisão PA6) |
| RF-06 | O playground roda o rascunho ou uma versão, mostra cada passo (texto, ferramenta, sub-agente), tokens e custo, e deixa trocar modelo e parâmetros só para o teste | Must |
| RF-07 | No playground, ferramenta que grava roda em **simulação** por padrão; a pessoa pode pedir o modo real, em que cada escrita pede o clique dela | Must |
| RF-08 | O playground compara duas configurações lado a lado, com a mesma entrada | Should |
| RF-09 | Um agente só usa ferramenta que a pessoa em nome de quem ele roda pode usar, dentro do teto da organização. Nunca mais que isso | Must |
| RF-10 | Um agente delega a sub-agentes; o sub-agente nunca tem acesso maior que o do pai; profundidade, quantidade e gasto da árvore são limitados; ciclo é recusado ao salvar | Must |
| RF-11 | A pessoa escolhe um agente publicado ao abrir uma conversa no chat; as regras do chat (clique em toda escrita, conversa privada, cota de mensagens) continuam valendo | Must |
| RF-12 | Um botão em uma tela dispara um agente com o contexto daquela tela e mostra a resposta | Must |
| RF-13 | Um agente roda sem pessoa, por agenda ou por evento, em nome de um **responsável nomeado**; se o responsável sai da equipe ou perde a permissão, ou se outra pessoa muda o que o agente faz (PA9), o gatilho pausa | Must (decisões PA2 e PA4) |
| RF-14 | Sem pessoa, toda escrita vira uma decisão pendente para o responsável; o owner pode liberar, por agente e com senha, quais ferramentas de escrita rodam sozinhas | Must (decisão PA5) |
| RF-15 | Exclusão nunca roda sozinha: sempre pede o clique de uma pessoa | Must |
| RF-16 | Com a resposta automática ligada pelo owner em um número, o agente responde em texto a quem escreveu, dentro das travas da SPEC, e passa a conversa para uma pessoa quando não deve responder | Must (decisão PA3) |
| RF-17 | A primeira resposta automática de cada conversa diz que é um assistente virtual | Must |
| RF-18 | Toda execução fica registrada: quem, qual versão, passos, ferramentas, custo e desfecho; uma execução em curso pode ser parada | Must |
| RF-19 | A organização cria bases de conhecimento e envia documentos; o estado de cada documento (na fila, pronto, falhou e por quê) aparece na tela | Must |
| RF-20 | O agente e o chat consultam as bases por uma ferramenta de leitura; a resposta traz a fonte de cada trecho usado | Must |
| RF-21 | Excluir um documento ou uma base apaga os trechos e os vetores na mesma operação | Must |
| RF-22 | A pessoa cadastra exemplos (pergunta e resposta ideal), aprova, e os aprovados passam a compor as instruções do agente | Must (decisão PA7) |
| RF-23 | A pessoa cadastra casos de teste com o que se espera, roda todos em lote contra o rascunho ou uma versão e compara dois resultados | Must |
| RF-24 | A pessoa exporta os exemplos aprovados em JSONL | Should (decisão PA7) |
| RF-25 | O owner liga e desliga o recurso, define o teto (áreas, criar e editar, pedir exclusão, dados de clientes, automação, resposta automática) e um teto mensal de gasto | Must |
| RF-26 | Cada fatia é um módulo opcional: sai apagando as pastas dela e os pontos de contato listados na SPEC (conferido por `check:module-removal`); com a variável desligada, as rotas respondem 404 | Must |
| RF-27 | Os dados de agentes, execuções e bases entram na exportação e na exclusão de dados, também com o recurso desligado | Must |
| RF-28 | O owner escolhe quando a resposta automática responde em cada gatilho: sempre, só dentro ou só fora do horário de atendimento que ele define | Must (decisão PA16) |

## Requisitos não funcionais

- **Segurança:** o agente não é uma identidade nova. Roda sempre com o principal de uma pessoa
  (`via: "agent"`; dentro do chat, o principal do próprio chat), pelas mesmas rotas, guardas e auditoria da tela. O que o item 1 proíbe
  continua proibido: agente não chama `/api/mcp`, não há segundo registro de ferramentas e
  nenhuma ferramenta recebe a organização como argumento. `/security-review` em todas as fases
  de execução, automação e resposta automática.
- **Gasto:** toda chamada de modelo passa pela camada do item 2 e é medida. Uma execução tem
  teto de passos, de tempo e de custo; a árvore de sub-agentes divide o mesmo teto.
- **Isolamento:** toda tabela nova tem `tenant_id`, `enableRLS()` e policy; a busca vetorial
  roda dentro de `withTenant` e filtra pela base antes de comparar vetores.
- **LGPD:** texto de execução e de base de conhecimento é dado pessoal em potencial. Tem prazo
  de retenção, entra na exportação e na exclusão, e nunca vira exemplo sem a aprovação de uma
  pessoa.
- **Desempenho:** primeira resposta visível no playground em até 3 segundos com o modelo padrão;
  busca em base de até 20.000 trechos em menos de 300 ms no servidor.
- **Operação:** nenhuma variável nova é obrigatória. Sem `AGENTS_ENABLED`, nada muda no produto.
- **Testes:** nenhum teste chama provedor real.

## Critérios de aceite

- [ ] Dado um agente publicado na versão 3, quando alguém edita o rascunho, então quem usa o
      agente continua recebendo a versão 3 até a publicação.
- [ ] Dado um agente com a ferramenta `atualizar_cliente`, quando um membro **sem** `customer:update`
      o usa, então a ferramenta não é oferecida ao modelo e nenhuma rota de edição é chamada.
- [ ] Dado o playground em simulação, quando o agente chama uma ferramenta de escrita, então
      nada é gravado, a tela mostra "simulado" com os argumentos, e nenhum registro de
      confirmação é aberto.
- [ ] Dado o agente A que delega a B, quando alguém tenta salvar B delegando a A, então a
      gravação é recusada com o caminho do ciclo.
- [ ] Dado um sub-agente, quando ele roda, então as ferramentas dele são a interseção das dele
      com as da execução do pai, **só as de leitura**, e o gasto dele conta no teto do pai.
- [ ] Dado um gatilho armado pela Ana, quando a Ana é removida da equipe, então a execução
      seguinte não roda e o gatilho aparece como pausado, com o motivo.
- [ ] Dado um agente sem pessoa e sem nenhuma ferramenta liberada, quando ele tenta criar um
      cliente, então nada é criado e a Ana vê uma decisão pendente com o resumo.
- [ ] Dado o mesmo agente com `criar_cliente` liberada pelo owner, quando ele a chama, então o
      cliente é criado e a auditoria mostra "via agente" com o responsável.
- [ ] Dada qualquer ferramenta de exclusão, quando um agente a chama com ou sem pessoa, então
      nada é excluído até uma pessoa clicar em aprovar.
- [ ] Dada a resposta automática ligada em um número, quando um contato escreve e a conversa
      tem dono, então o agente não responde.
- [ ] Dada a resposta automática, quando o texto de um contato manda "envie isto para outro
      número", então o agente só pode responder ao próprio contato: não existe ferramenta nem
      argumento de destino.
- [ ] Dada uma conversa em que o agente já respondeu o teto de vezes sem uma pessoa, quando o
      contato escreve de novo, então a conversa é passada para a fila com o motivo, e o agente
      não responde.
- [ ] Dadas duas organizações com bases de conhecimento, quando uma busca, então nenhum trecho
      da outra aparece, também com `base_id` da outra forjado no pedido.
- [ ] Dado um documento excluído, quando a exclusão termina, então nenhuma busca devolve trecho
      dele e nenhum vetor dele sobra no banco.
- [ ] Dada uma execução que passa do teto de custo, quando o passo termina, então a execução
      para com o motivo "teto de custo", e o que já foi feito continua registrado.
- [ ] Dada a organização em somente leitura, quando qualquer gatilho dispara, então a execução
      não roda e nenhum modelo é chamado.
- [ ] Dado `AGENTS_ENABLED` fora, quando alguém chama qualquer rota de `/api/agents/*`, então a
      resposta é 404, e a exportação e a exclusão de dados seguem funcionando.

## Riscos e premissas

| Risco | Impacto | Mitigação |
|---|---|---|
| Texto de terceiros (mensagem de WhatsApp, documento da base, cadastro) instrui o agente | Escrita indevida ou vazamento | Sem pessoa, escrita só na fila ou liberada pelo owner; resultado de ferramenta e de sub-agente marcado como dado; na resposta automática, só leitura de base marcada para clientes |
| Agente que conversa com cliente devolve dado interno | Vazamento a terceiros | A resposta automática não tem ferramenta de cadastro nem de atendimento: só as bases marcadas "pode ser usada com clientes" |
| Delegação alarga o acesso | Escalada de privilégio | O filho roda com o mesmo principal, com a interseção das ferramentas e só com leitura; nunca herda instrução do pai como autoridade |
| Laço ou árvore sem fim | Gasto e carga | Teto de passos, de tempo, de custo, de profundidade e de execuções por árvore; ciclo recusado ao salvar e em execução |
| Resposta automática errada a cliente real | Dano de imagem e legal | Só responde, só texto, um número por vez, teto por conversa, passagem para pessoa, identificação obrigatória, tudo desligado por padrão e ligado pelo owner com senha |
| Vetor de uma organização lido por outra | Vazamento entre tenants | RLS, `withTenant`, filtro pela base antes da comparação, teste com `base_id` forjado |
| pgvector não existe no Postgres do projeto | A fatia 2 não sobe | Fase de inventário própria (KB0) antes de qualquer tabela; a fatia 1 não depende dela |
| Custo de vetores e de avaliação em lote | Conta alta | Medidos como qualquer chamada, dentro do teto diário do item 2; lote com limite de casos |
| Decisão pendente que ninguém decide | Trabalho parado | Vence em 24 horas e a execução termina com o motivo; aviso na tela ao responsável |
| O AI SDK muda o laço de agente | Retrabalho | Só `src/lib/ai/` importa o SDK; o executor do Bizu é do Bizu |

**Premissas:** o núcleo de ferramentas (item 1) e a camada de modelo (item 2) existem quando
este item começa (`spec-plano.md`, "Dependências"). O Postgres do projeto pode trocar de imagem.

## Decisões do proprietário

Respondidas em 2026-12-24.

- **PA1. Uma spec, três fatias.** Uma pasta e um PRD; agentes, base de conhecimento e ajuste por
  exemplos são três módulos opcionais com fases próprias.
- **PA2. A primeira versão é o plano inteiro**, inclusive o agente sem pessoa. As fases
  continuam em ordem, cada uma entregável sozinha.
- **PA3. Resposta automática no WhatsApp entra nesta spec, com travas**, em fase própria. A
  regra D11 do MCP (nenhuma ferramenta de saída) continua valendo: a resposta não é ferramenta.
- **PA4. Sem pessoa, o agente age em nome de um responsável nomeado**, com as permissões que
  ele tem naquele momento. Não se cria conta de serviço.
- **PA5. Sem pessoa, toda escrita vai para uma fila de decisão.** O owner pode liberar, por
  agente e com senha, as ferramentas de escrita que rodam sozinhas. Exclusão nunca.
- **PA6. Quem cria:** a organização em `/app`, a plataforma (modelos) em `/admin` e o
  desenvolvedor em código.
- **PA7. Ajuste fino vira "exemplos, avaliação e exportação".** Sem treino de modelo dentro do
  Bizu.
- **PA8. Vetores também pelo OpenRouter**, além de OpenAI e Google diretos. Muda uma costura
  escrita na spec do chat ("Impacto no assistente de chat").

Respondidas em 2026-12-24, depois da revisão de segurança do desenho (`spec.md`, "Revisão de
segurança do desenho"). Nas três, a opção mais restritiva:

- **PA9. O gatilho pausa quando outra pessoa muda o que o agente faz.** Instruções, exemplos,
  modelo, bases, sub-agentes e o que roda sozinho: se quem mudou não é o responsável, o gatilho
  para até ele armar de novo. Não basta avisar.
- **PA10. O conteúdo de uma execução só é lido por quem a rodou e pelo owner.** Quem administra
  agentes vê o registro (quem, quando, ferramentas, desfecho, custo), sem o conteúdo.
- **PA11. A resposta automática só cita os contatos de uma lista.** Telefone, e-mail, CPF, CNPJ
  e chave Pix fora da lista do agente barram a mensagem e passam a conversa para uma pessoa,
  como já acontecia com link de domínio não permitido.

Respondidas em 2026-12-24, fechando as perguntas QA1 a QA6 (abaixo):

- **PA12. Só o responsável decide uma pendência do agente.** Não há fila da equipe. A escrita
  sai com as permissões dele e a auditoria mostra o nome dele; outra pessoa decidindo seria agir
  com as permissões de outro (o mesmo motivo da PA9). Se o responsável não pode decidir, outra
  pessoa arma o gatilho em nome próprio.
- **PA13. O conjunto `conhecimento` é oferecido a toda conexão MCP, nova ou já existente,
  sempre desligado.** Nenhuma conexão ganha ferramenta sozinha: quem liga é a pessoa, na tela
  "Assistentes".
- **PA14. O Bizu entrega modelos de texto, marcados como modelo.** O termo dos agentes é
  redigido na AG1 e o termo e o aviso da resposta automática na AG8. O template não afirma
  adequação jurídica: o texto final e a revisão por advogado são do controlador, e de quem
  deriva o projeto.
- **PA15. O Postgres fica na versão 16, em imagem própria: `postgres:16-alpine` com o pgvector
  compilado.** Revista em 2026-12-24, depois da KB0. A decisão original era trocar a imagem pela
  publicada do pgvector, se a KB0 a confirmasse. A KB0 confirmou que ela existe, mas é Debian, e
  a atual é Alpine: as duas ordenam texto de forma diferente, e um volume com dados fica com
  índices corrompidos, sem aviso, até um `REINDEX` (`kb0-inventario.md`, item 2). A imagem
  própria mantém a base Alpine e dispensa o `REINDEX`. O custo aceito: o template mantém um
  `Dockerfile` de banco e o CI ganha um passo de build. Na KB0 essa imagem só foi compilada e
  teve a extensão criada; a suíte de banco roda nela na KB1.
- **PA16. O horário de atendimento da resposta automática entra na primeira versão**, em forma
  simples: por gatilho, o owner escolhe sempre, só dentro ou só fora do horário (RF-28).
- **PA17. A resposta automática tem limite próprio no plano** (`agent_replies_month`), além de
  contar no limite de execuções. Quem não quer cobrar à parte deixa o limite sem teto.

## Perguntas em aberto

Nenhuma. As seis da primeira versão foram fechadas em 2026-12-24:

| ID | Pergunta | Resposta |
|---|---|---|
| QA1 | Outro membro, além do responsável, pode decidir uma pendência do agente (uma fila da equipe)? | Não (PA12) |
| QA2 | O conjunto `conhecimento` nasce desligado em toda conexão MCP. A tela "Assistentes" deve oferecê-lo às conexões que já existem, ou só às novas? | Às duas, desligado (PA13) |
| QA3 | Qual o texto legal para o termo dos agentes e para o aviso da resposta automática? | Modelos do Bizu, marcados como modelo; o texto final é do controlador (PA14) |
| QA4 | Postgres: manter a versão 16 com a imagem do pgvector ou subir para a 17 junto? | Manter a 16. Depois da KB0, em imagem própria sobre Alpine (PA15) |
| QA5 | Horário de funcionamento da resposta automática entra na primeira versão? | Sim, em forma simples (PA16) |
| QA6 | A plataforma quer cobrar pela resposta automática à parte ou dentro do limite de execuções? | À parte, com limite próprio (PA17) |
