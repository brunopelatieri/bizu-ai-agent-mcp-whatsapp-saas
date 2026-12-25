# SPEC, parte 6: interface

- **Índice:** `spec.md`. **Fases:** toda fase com tela.
- Todas as telas são client-only, sem `loader` com dado sensível: TanStack Query e `apiFetch`
  (`src/lib/api/client.ts`). Rotas em `src/routes.ts`, páginas em `src/pages/`.
- O servidor decide; a tela só esconde. Botão escondido não é permissão.

## Mapa

| Tela | Rota | Quem vê | Fase |
|---|---|---|---|
| Lista de agentes | `/app/agentes` | `agent:read` | AG1 |
| Editor do agente (definição, teste, versões, gatilhos, exemplos, avaliação, execuções) | `/app/agentes/:id` | `agent:read`; edição com `agent:manage` | AG1 em diante |
| Execuções da organização | `/app/agentes/execucoes` | `agent:read` (as próprias) ou `agent:manage` (o registro de todas, sem conteúdo) | AG2 |
| Detalhe de uma execução | `/app/agentes/execucoes/:runId` | idem; o **conteúdo** só para a pessoa da execução e para o owner (A41) | AG2 |
| Em meu nome (gatilhos, execuções, decisões) | `/app/agentes/em-meu-nome` | `agent:arm` | AG7 |
| Modelos da plataforma | `/app/agentes/modelos` | `agent:manage` | AG6 |
| Configuração (ligar, teto, gasto, resposta automática) | `/app/configuracoes/agentes` | owner | AG1, AG7, AG8 |
| Bases de conhecimento | `/app/conhecimento`, `/app/conhecimento/:baseId`, `/app/conhecimento/:baseId/:documentId` | `knowledge:read` | KB1 |
| Modelos de agente, agentes em código, uso | `/admin/agentes`, `/admin/agentes/:id` | `platform_owner` | AG6 |
| Modelos de vetores no catálogo | `/admin/ia` (a tela do item 2, com o tipo `embedding`) | `platform_owner` | KB1 |

Menu (`src/lib/constants/app-nav.ts`): "Agentes" (`permission: "agent:read"`, `badge` com as
decisões pendentes de quem está logado) e "Conhecimento" (`permission: "knowledge:read"`). No
`admin-nav.ts`: "Agentes". Os itens só existem com o módulo ligado: `/api/me` traz `agents` e
`knowledge`, e sem eles o item não é desenhado.

## Componentes

`src/components/agents/`, `src/components/knowledge/` e `src/components/agent-tuning/`. Usam os
componentes base de `src/components/ui/`.

- **Faltam no projeto** (conferido): `checkbox`, `switch` e `alert`. O chat (item 2) já os
  prevê; quem chegar primeiro cria, o outro usa.
- **Mensagem, cartão de confirmação, cartão de exclusão, markdown seguro e parte de
  ferramenta** são os do chat. Para o módulo `agents` existir sem o chat, esses componentes de
  apresentação ficam em `src/components/ai/` (Impacto no assistente de chat, item 9; conferido na
  AG0: a tela lê o stream sem o módulo do chat), e o chat
  e os agentes os importam de lá. O teste de arquitetura do chat passa a aceitar as duas pastas
  como as únicas que importam `@ai-sdk/react` e `react-markdown`. Markdown segue as regras do chat: imagem não vira `<img>`,
  HTML vira texto, link externo vira texto (PC11).
- Das referências, como **ideia de interface** (nada copiado sem conferir a licença do trecho,
  `spec-referencias.md`): mensagens aninhadas por `parentId` para sub-agente, lista de fontes,
  cascata de passos com duração, e medidor de custo (assistant-ui, MIT); painel de configuração
  ao lado do teste e barra de versões (Studio do Mastra, fora das pastas `ee/`).

## Lista de agentes

- Uma linha por agente: nome, descrição, estado (rascunho, publicado com o número da versão,
  arquivado), onde roda (chat, ação, gatilho), selo "do sistema" nos de código, selo "responde
  clientes" nos `external`, e aviso de gatilho pausado.
- Ações: novo, novo a partir de modelo, duplicar, arquivar, restaurar, excluir (com a lista do
  que impede).
- Vazio: explica o que é um agente em duas frases e oferece os modelos da plataforma.
- Sem o recurso ligado na organização, quem é owner vê o convite para ligar; quem não é, vê
  "peça ao responsável".

## Editor do agente

Duas colunas no computador: à esquerda a definição, à direita o teste. No celular, abas.

**Definição** (formulário, salvo como rascunho a cada pausa de digitação, com o estado "salvo"):

| Bloco | Conteúdo |
|---|---|
| Identidade | Nome, descrição, slug |
| Instruções | Texto, com contador (16.000) e o aviso "não ponha senha nem chave aqui" |
| Modelo | Seletor do catálogo; "padrão da organização"; temperatura, saída máxima, raciocínio quando o modelo tem |
| Ferramentas | Por conjunto, com cada ferramenta marcável. Cada uma mostra a categoria (ler, criar e editar, excluir) e se o **teto atual** e as **suas permissões** a deixam rodar. Ferramenta que lê texto de terceiros tem o selo |
| Conhecimento | Bases, até 5 (só com o módulo `knowledge`) |
| Sub-agentes | Agentes publicados, com apelido e descrição; o editor mostra a árvore e recusa ciclo na hora |
| Limites | Passos, custo máximo, tempo |
| Onde roda | Chat, ação na tela, gatilho; "com quem fala" (equipe ou clientes) |
| Resposta a clientes | Só em `external`: identificação obrigatória, endereços permitidos (um host por linha, sem `https://`), contatos permitidos (telefones, e-mails, CPF, CNPJ e chaves Pix que a resposta pode citar), tamanho máximo. A tela explica: "o que não estiver nestas listas não é enviado; a conversa passa para uma pessoa" |

- **Barra de versões** no topo: "rascunho com mudanças não publicadas", versão ativa, botão
  **Publicar** (abre o resumo: o que mudou, o alcance efetivo, os gatilhos que vão pausar e o
  aviso "não avaliada"), e o histórico com comparação entre duas versões, campo a campo.
- **Aviso de conflito:** outra pessoa salvou o rascunho; a tela mostra e oferece recarregar.
- **Somente leitura** para quem não tem `agent:manage` e para agente do sistema.

**Teste (playground):**

- Campo de entrada, seletor do que testar (rascunho, versão ativa, versão antiga), modelo e
  parâmetros só do teste.
- Interruptor **"Modo real"**, desligado, com o texto "as escritas serão feitas de verdade,
  uma a uma, com a sua confirmação". Só aparece com escrita no teto.
- A resposta em streaming, com cada passo dobrável: texto, ferramenta (argumentos, resultado
  cortado, selo "simulado"), delegação (a execução do sub-agente aninhada), pendência (cartão).
- Rodapé: passos, tokens, custo, tempo até o primeiro pedaço, motivo de parada.
- **"O que vai ao modelo":** instruções montadas, lista de ferramentas com descrição e o peso
  estimado em tokens.
- **Lado a lado:** segunda coluna com outra configuração, mesma entrada, sempre em simulação.
- Em cada execução: **Parar**, **Virar exemplo**, **Virar caso de teste**.

**Outras abas do editor:** Gatilhos, Exemplos, Avaliação e Execuções deste agente.

## Execuções

- Lista com filtros (agente, modo, situação, só as minhas), e por linha: quem, quando, versão,
  passos, custo, situação.
- Detalhe: a árvore de execuções (raiz e sub-agentes), a linha do tempo de passos com duração e
  custo, o conteúdo de cada passo enquanto não foi podado ("conteúdo removido após 30 dias"
  depois), o motivo de parada e os links para o que a auditoria registrou. Para quem não é a
  pessoa da execução nem o owner, o lugar do conteúdo mostra "o conteúdo desta execução só é
  visível para `<pessoa>` e para o owner" (A41). A pessoa e o owner têm "Apagar conteúdo
  agora".
- Execução de **modo chat**: só os números. A tela diz "o conteúdo fica na conversa de quem a
  teve".

## Gatilhos, decisões e "Em meu nome"

- **Aba Gatilhos:** lista, situação (armado, pausado com o motivo, desarmado), responsável,
  próxima execução, última situação. Criar pede o tipo (agenda, evento, resposta automática).
- **Armar** abre um diálogo em três partes: o alcance efetivo; o que roda sozinho e o que vai
  para a sua fila; a frase de responsabilidade e o campo de senha. Ao **armar de novo** depois
  de uma pausa, o diálogo mostra também o que mudou desde o retrato anterior (instruções,
  exemplos, modelo, bases, sub-agentes, autonomia) e quem mudou.
- **Pausa por mudança de outra pessoa (A40):** antes de publicar, de mexer em exemplo aprovado
  ou de liberar autonomia, a tela avisa "isto pausa o gatilho de `<pessoa>`". Depois, o
  responsável e o owner veem o aviso na lista, com o motivo e o atalho para armar de novo.
- **Autonomia** (só owner): lista das ferramentas de escrita do alcance, cada uma com um
  interruptor e a explicação do risco; salvar pede senha. Liberar mais uma ferramenta em agente
  com gatilho de outra pessoa mostra antes quais gatilhos pausam.
- **Em meu nome:** três blocos. Decisões pendentes (cartões iguais aos da conversa, com o
  agente, o gatilho, o que disparou e o prazo); gatilhos que armei; execuções recentes.
- **Decisão vencida** aparece como vencida, com o que teria sido feito.

## Configuração (owner)

`/app/configuracoes/agentes`, no molde da tela do chat:

- Ligar e desligar, com o termo. Desligar é um clique e funciona em somente leitura.
- Teto: conjuntos, criar e editar, pedir exclusão, dados de clientes, automação, resposta
  automática. Cada um que liga pede senha.
- Gasto: teto mensal, uso do mês contra os limites do plano, por agente. A tela diz que o teto
  mensal cobre execuções, playground e avaliação, e que vetores da base de conhecimento ficam
  fora, com limite diário próprio.
- Resposta automática: números, o agente de cada um, situação, quando responde, e o atalho
  para armar. O gatilho tem "Quando o assistente responde": sempre, só no horário de
  atendimento ou só fora dele, com a grade por dia da semana e o fuso. A tela diz o efeito:
  "fora desse período o assistente não responde e a conversa fica na fila da equipe".
- Agentes do sistema: ligar e desligar cada um.

## Base de conhecimento

- **Lista de bases:** nome, descrição, com quem pode ser usada, documentos, situação.
- **Base:** documentos com situação (na fila, processando, pronto, falhou com o motivo em
  português e o botão de tentar de novo), envio por arrastar ou por texto, e o aviso de dado
  pessoal quando a varredura acha sinal. Em base que responde a clientes, o documento
  sinalizado mostra "fora das respostas a clientes" e o botão de confirmar, um por um.
- **Passar a base para "responde a clientes":** diálogo com a frase "tudo nesta base pode ser
  lido por quem escrever ao número", a lista dos documentos sinalizados (que ficam de fora até
  a confirmação de cada um) e o campo de senha.
- **Testar busca:** um campo que roda a busca e mostra os trechos com a relevância. É como o
  owner descobre se a base responde.
- **Documento:** os trechos, o arquivo original e excluir.
- **Trocar modelo de vetores:** diálogo com a estimativa de custo e a barra de andamento.
- **Buscar texto exato** nos trechos, para atender pedido de titular.

## Na conversa do chat e na caixa de entrada

- **Chat:** o seletor de agente ao abrir a conversa, o nome do agente no cabeçalho, as
  delegações como passos aninhados e a seção "Fontes" abaixo da resposta.
- **Botão de ação** (`<AgentAction>`): abre um painel lateral com a resposta e os cartões.
- **Caixa de entrada:** a bolha "Assistente virtual", o selo "Aguardando pessoa" na lista e no
  cabeçalho, e o botão "Devolver ao assistente virtual".

## `/admin/agentes`

- Modelos: o mesmo editor, sem bases, sem sub-agentes, sem gatilhos e **sem teste**: modelo
  não roda no `/admin`. A tela diz "copie para uma organização de teste para experimentar".
- Agentes do sistema: lista dos definidos em código, modelo escolhido e ligado ou desligado.
- Uso: execuções e custo por organização e por dia, contra o teto diário do item 2.
- Interruptor geral da plataforma: o freio de emergência. Desligar pede confirmação e diz o
  que para ("nenhum agente roda em nenhuma organização; cadastro e leitura continuam").
  Enquanto desligado, `/app/agentes` mostra o aviso "os agentes estão temporariamente
  desligados pela plataforma".

## Estados e acessibilidade

- Toda lista tem os estados vazio, carregando, erro e sem permissão. Erros com código estável
  têm mensagem em português na tela (`AGENT_BUSY`, `PLAN_LIMIT_REACHED`, `AGENT_BUDGET_REACHED`
  e os demais).
- Organização em somente leitura: as telas abrem, e os botões de rodar, armar e enviar ficam
  desabilitados com o motivo.
- Sessão personificada: nada roda e nada é editado; a tela diz por quê.
- Cartões de decisão são os do chat: o botão que exclui usa a variante destrutiva e nunca
  recebe o foco sozinho, e o resumo é lido por leitor de tela.
- Streaming com `aria-live` moderado, e o botão Parar sempre alcançável pelo teclado.
