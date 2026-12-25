# PRD: MCP (servidor para assistentes de IA)

- **Status:** aprovado em 2026-12-24 pelo proprietário. Decisões dele registradas em
  "Decisões do proprietário"; a P6 segue em aberto, porque depende de teste
- **Data:** 2026-12-24
- **Responsável:** Bruno Pelatieri
- **Programa:** IA no template, item 1 de 4. Depois vêm, em specs próprias e nesta ordem: o
  assistente de chat nativo, o cadastro de agentes (sub-agentes, playground, RAG e fine-tuning) e a
  atualização da otimização de contexto. Os itens 2 e 3 reutilizam o registro de ferramentas
  definido aqui.

> O PRD responde **o quê** e **por quê**. Tabelas, endpoints e componentes ficam na SPEC.

## Problema

Quem trabalha numa organização já usa um assistente de IA (Claude, ChatGPT, Grok) no dia a dia.
Para perguntar algo sobre os próprios clientes, as conversas do atendimento ou a equipe, a pessoa
copia e cola dados da tela para o assistente. É lento, sai do controle da organização e não deixa
rastro.

O protocolo MCP resolve isso: o assistente consulta e altera o sistema em nome da pessoa, por
ferramentas que o sistema publica. O Bizu não tem essa porta. Quem deriva um produto dele precisa
inventar servidor, autorização, registro de ferramentas, travas e auditoria, e os dois projetos que
já fizeram isso mostram o custo de fazer depois:

- No NexWei (mesma base do Bizu), o MCP entrou com o produto pronto: doze fases, onze achados de
  segurança só na autorização, rotas antigas sem auditoria descobertas no caminho e o peso da lista
  de ferramentas revisto quatro vezes.
- No ZAP CRM BR, o MCP, o agente interno e o assistente da plataforma ganharam cada um o seu
  registro de ferramentas, com regras de segurança duplicadas entre eles.

O template também vai ganhar um assistente de chat próprio e agentes. Se as ferramentas do MCP e as
dos agentes nascerem separadas, o projeto repete o segundo problema.

## Objetivo e métrica de sucesso

- **Objetivo:** o Bizu já nasce com o MCP pré-implementado e com o paradigma instalado. Os recursos
  que o template tem hoje já são ferramentas; o projeto derivado só acrescenta as ferramentas da
  sua regra de negócio; a mesma definição de ferramenta serve o assistente de terceiros (MCP) e,
  nas próximas specs, o assistente e os agentes do próprio produto.
- **Métricas:**
  - Uma pessoa da equipe conecta o Claude ou o ChatGPT à sua organização em até 5 minutos, colando
    um endereço e aceitando uma tela, sem copiar chave nem token.
  - Um desenvolvedor de projeto derivado publica uma ferramenta de consulta sobre uma rota que já
    existe com um arquivo de até 30 linhas e um teste, sem tocar na autorização nem no servidor.
  - Uma conexão típica (o conjunto básico e três conjuntos) fica dentro do teto de peso da lista de
    ferramentas definido na SPEC, medido por teste.
  - Revogar uma conexão vale na chamada seguinte do assistente.
  - O teste de registro prova, pelos nomes, que não existe ferramenta de saída, de cobrança nem de
    personificação, e que nenhuma ferramenta executa exclusão: excluir é sempre um pedido que a
    pessoa aprova na tela.
  - Apagar a pasta do módulo e a linha que o liga deixa lint, typecheck e testes verdes.

## Usuários

| Perfil | Precisa conseguir |
|---|---|
| Owner do tenant | Ligar o recurso para a organização, aceitar o termo, definir o teto (o que os assistentes podem fazer e em quais áreas), ver e revogar todas as conexões e ver a atividade |
| Admin e membro do tenant | Conectar o próprio assistente dentro do teto do owner e das próprias permissões, e revogar as suas conexões |
| Proprietário da plataforma | Ligar o recurso na instalação, escolher quais aplicativos podem conectar, definir em quais planos entra e quantas conexões cada plano permite, ver as conexões por organização e desligar tudo de uma vez. Conectar o próprio assistente à administração, **só para consultar** organizações, planos e usuários |
| Desenvolvedor de projeto derivado | Acrescentar ferramentas da própria regra de negócio com poucas linhas, com as travas e os testes do template valendo sozinhos |
| Cliente ou lead do portal | Nada: o portal fica fora (decisão P1) |

## Escopo

**Dentro:**

- Servidor MCP remoto no endereço do próprio sistema, no mesmo processo, para os aplicativos
  Claude, ChatGPT e Grok, na web e no computador.
- Autorização pela conta da pessoa: o aplicativo abre a tela do Bizu, a pessoa entra, escolhe
  **uma** organização, o que o assistente pode fazer e aceita. Sem chave de API.
- Conexão por pessoa, organização e aplicativo, com revogação pela pessoa e pelo owner.
- O assistente pode exatamente o que a pessoa pode na tela, nunca mais: mesmas permissões, mesmo
  tenant, mesmos limites do plano, mesma auditoria.
- Desligado por padrão em três níveis: a instalação, a organização e a conexão.
- Registro único de ferramentas, com contrato de entrada, permissão, categoria, confirmação,
  anotações e conjunto, feito para ser reaproveitado pelo assistente e pelos agentes do produto.
- Conjunto inicial de ferramentas sobre o que o template já tem: clientes, etiquetas, campos
  adicionais, equipe, atendimento (conversas e mensagens), números de WhatsApp, plano e
  assinatura, auditoria e a própria conta.
- Ferramentas agrupadas em conjuntos: o owner libera as áreas, a pessoa escolhe as da sua conexão,
  e o que não foi escolhido não chega ao assistente.
- Confirmação em duas etapas para o que altera algo que já está em uso.
- Exclusão de registros do cadastro (cliente, etiqueta, campo adicional), desligada por padrão e
  sempre aprovada pela pessoa na tela do Bizu: o assistente pede, a pessoa vê o que vai sair e
  clica.
- Consulta à administração da plataforma pelo proprietário (organizações, planos e usuários), em
  conexão separada, só de leitura, com 2FA obrigatório e sem alcançar os clientes dos owners.
- Telas em `/app` (ligar, conectar, ver, revogar, atividade) e em `/admin` (aplicativos
  permitidos, conexões por organização, desligar), e um guia de conexão para os três aplicativos.
- O paradigma: toda spec nova declara o seu "Impacto no MCP", inclusive quando é nenhum.

**Fora:**

- Enviar mensagem de WhatsApp ou e-mail, iniciar conversa, convidar pessoas, criar link público:
  nenhuma ação que faça o sistema falar com alguém de fora.
- Cobrança: marcar pagamento, trocar plano, checkout, faturas em escrita.
- Exclusões da LGPD com carência (conta e organização), exclusão de organização, usuário ou
  pessoa do portal pela administração, exportação de dados e retenção.
- Qualquer escrita na administração da plataforma: suspender, banir, trocar plano, editar, excluir.
- Configurar (criar etiqueta e campo adicional, renomear número): fica desenhado para a fase
  seguinte.
- Personificação, suspender ou banir, papéis e permissões, sessões, 2FA, senha.
- Segredos de qualquer tipo (credenciais de canal, de pagamento, tokens), nem para leitura.
- Arquivos: envio, download e mídia das conversas.
- O assistente de chat nativo, os agentes, o RAG e as chaves dos provedores de LLM: são das
  próximas specs. Aqui entra só o que o registro de ferramentas precisa para não fechar essa porta.
- Servidor MCP local (stdio), pacote npm e chave de API por organização.
- Publicação nos diretórios de conectores do Claude e do ChatGPT (o projeto derivado decide).

## Requisitos funcionais

| ID | Requisito | Prioridade |
|---|---|---|
| RF-01 | A pessoa cola o endereço do MCP no aplicativo (Claude, ChatGPT ou Grok) e é levada à tela de autorização do Bizu, sem informar chave | Must |
| RF-02 | Na autorização, a pessoa entra com a própria conta (com 2FA, se tiver), escolhe uma organização, vê o nome do aplicativo e o que ele poderá fazer, escolhe as áreas e aceita o termo; nada vem marcado além de consultar | Must |
| RF-03 | O assistente só enxerga e altera o que a pessoa enxerga e altera na tela, na organização escolhida; mudar o papel da pessoa ou removê-la da equipe vale na chamada seguinte | Must |
| RF-04 | O recurso nasce desligado na instalação, em cada organização e em cada capacidade além de consultar; só o owner liga para a organização, depois de aceitar o termo | Must |
| RF-05 | O owner define o teto da organização: quais áreas, se os assistentes podem criar e editar e se podem pedir exclusão; a pessoa só escolhe dentro do teto | Must |
| RF-06 | A pessoa vê as próprias conexões (aplicativo, organização, o que pode, último uso) e revoga qualquer uma; o owner vê e revoga as de toda a organização; a revogação vale na chamada seguinte | Must |
| RF-07 | Toda ação feita por assistente aparece na auditoria da organização como feita pela pessoa "via assistente", com o aplicativo; a organização vê a atividade por conexão, sem o conteúdo das chamadas | Must |
| RF-08 | A pessoa é avisada por e-mail a cada nova conexão na sua conta; trocar ou redefinir a senha encerra as conexões | Must |
| RF-09 | O assistente consulta clientes (busca, detalhe, etiquetas e campos adicionais), equipe, plano e uso, números de WhatsApp e o contexto da conexão | Must |
| RF-10 | O assistente consulta as conversas do atendimento que a pessoa pode ver e lê as mensagens, com o texto dos contatos marcado como conteúdo de terceiros; esta área só entra com um interruptor próprio do owner, por conter dado pessoal de terceiros | Must |
| RF-11 | Com a capacidade de editar ligada, o assistente cria e atualiza clientes, aplica etiquetas, preenche campos adicionais e organiza o atendimento (assumir, transferir, encerrar, reabrir, favoritar), nos mesmos limites do plano | Must (decisão P3) |
| RF-12 | Alterar algo que já está em uso pede confirmação em duas etapas: o assistente recebe um resumo do que vai mudar e só executa ao devolver o código daquele resumo, que vale uma vez e por poucos minutos | Must |
| RF-13 | O desenvolvedor declara uma ferramenta em um só lugar (nome, descrição, entrada, permissão, categoria, confirmação, conjunto); declaração fora das regras faz o sistema falhar ao subir, não em produção | Must |
| RF-14 | A mesma declaração de ferramenta pode ser executada por outra porta de entrada (o assistente e os agentes do produto), com o mesmo contrato e as mesmas travas | Must |
| RF-15 | O proprietário da plataforma escolhe os aplicativos que podem conectar (lista fechada), vê as conexões por organização e desliga o recurso inteiro com uma variável | Must |
| RF-16 | O recurso respeita o plano: organização em plano sem o recurso não liga, e o número de conexões segue o limite do plano; os três planos de exemplo trazem o recurso, com limites crescentes | Must (decisão P4) |
| RF-17 | Organização suspensa, em somente leitura ou com 2FA obrigatório não cumprido tem o mesmo efeito no assistente que na tela | Must |
| RF-18 | Existe um guia de conexão, passo a passo, para Claude, ChatGPT e Grok, e um roteiro de teste manual por aplicativo | Must |
| RF-19 | O template traz a regra e o modelo da seção "Impacto no MCP" para toda spec nova | Must |
| RF-20 | O proprietário da plataforma conecta um assistente à administração para **consultar** organizações, planos e usuários. A conexão é separada das de organização, exige 2FA, nasce desligada, não altera nada e não alcança os clientes dos owners | Must (decisão P2) |
| RF-21 | Com a capacidade de excluir ligada (pelo owner e na conexão), o assistente **pede** a exclusão de um cliente, de uma etiqueta ou de um campo adicional. Nada é excluído até a pessoa da conexão abrir a tela do Bizu, ver o registro e o que sai junto, e clicar em excluir. O pedido vence em poucos minutos e só essa pessoa o aprova | Must (decisão P3) |

## Requisitos não funcionais

- **Segurança:** falha fechada em tudo (variável inválida, banco fora, chave indisponível). O
  token do assistente não vale como sessão da API nem é repassado adiante. Nenhuma ferramenta de
  saída, para que um texto malicioso lido de uma mensagem de WhatsApp ou de um cadastro não consiga
  fazer o sistema enviar ou publicar algo. Texto escrito por terceiros chega ao assistente marcado
  como dado, não como instrução. Limite de chamadas por conexão.
- **Privacidade (LGPD):** tudo o que uma ferramenta devolve vai para o fornecedor do assistente
  (Anthropic, OpenAI, xAI), fora do controle da organização. Por isso: termo versionado, aceito
  pelo owner e por quem conecta; dado pessoal de terceiros só em áreas com interruptor próprio;
  resposta mínima (só os campos necessários, listas paginadas); nenhum conteúdo de chamada em log,
  auditoria ou monitoramento; conexões e aceites entram na exportação e na exclusão da pessoa.
- **Desempenho:** a lista de ferramentas de uma conexão é pequena por construção (conjuntos) e tem
  teto medido por teste. Toda ferramenta responde dentro do tempo que os aplicativos esperam.
- **Compatibilidade:** funciona nos três aplicativos sem configuração por aplicativo do lado da
  pessoa. Diferença entre eles fica documentada no guia, não em código espalhado.
- **Removível:** módulo opcional do template. Apagar a pasta e a linha de registro remove o
  servidor, as ferramentas e as telas; o que fica no núcleo é pouco, listado na SPEC e inerte.
- **Portável:** os contratos de entrada das ferramentas seguem um subconjunto de JSON Schema aceito
  pelos aplicativos MCP e pelos cinco provedores de LLM já escolhidos para as próximas specs
  (Anthropic, OpenAI, xAI, Gemini e OpenRouter).

## Critérios de aceite

- [ ] Dado o recurso desligado na instalação, quando qualquer endereço do MCP ou da autorização é
      chamado, então a resposta é a de um endereço que não existe.
- [ ] Dado o recurso ligado na instalação e desligado na organização, quando a pessoa tenta
      autorizar um aplicativo para ela, então a organização não aparece para escolha.
- [ ] Dado um membro com o papel padrão, quando conecta o Claude só com consultar e a área de
      clientes, então o assistente lista clientes e não encontra ferramenta de edição, de exclusão,
      nem de assinatura ou auditoria (que o papel dele não alcança na tela).
- [ ] Dada uma conexão viva, quando o owner a revoga, então a chamada seguinte do assistente é
      recusada e o aplicativo pede nova autorização.
- [ ] Dada uma conexão do tenant A, quando o assistente pede um cliente do tenant B pelo id, então
      recebe "não encontrado", igual a um id inexistente.
- [ ] Dado um membro sem permissão de supervisionar, quando o assistente lista conversas, então só
      vêm as que ele vê na tela.
- [ ] Dada uma ferramenta que altera algo em uso, quando o assistente a chama sem o código de
      confirmação, então nada muda e ele recebe o resumo; com o código, a mudança acontece uma vez.
- [ ] Dada uma mensagem de WhatsApp com instruções para o assistente, quando ele lê a conversa,
      então o texto chega no campo de conteúdo de terceiros e não existe ferramenta capaz de enviar
      mensagem, e-mail ou criar link.
- [ ] Dada uma ação de escrita feita por assistente, quando o owner abre a auditoria, então vê a
      pessoa, "via assistente" e o aplicativo, sem o conteúdo.
- [ ] Dada a organização em somente leitura, quando o assistente tenta editar, então recebe a
      mesma recusa da tela.
- [ ] Dado o token de um assistente, quando ele é apresentado a qualquer rota da API que não seja
      a do MCP, então a resposta é a de quem não está autenticado.
- [ ] Dado um desenvolvedor que declara uma ferramenta de consulta com método de escrita, ou uma
      ferramenta sobre uma rota proibida, quando o sistema sobe, então ele falha com a mensagem do
      motivo.
- [ ] Dada a exclusão ligada, quando o assistente pede para excluir um cliente, então o cliente
      continua existindo, o pedido aparece na tela da pessoa com o nome e o que sai junto, e só o
      clique dela exclui; o assistente não tem nenhum campo ou chamada que conclua a exclusão.
- [ ] Dado um pedido de exclusão, quando outra pessoa (inclusive o owner) ou o próprio assistente
      tenta aprová-lo, então é recusado.
- [ ] Dado o proprietário da plataforma com 2FA, quando conecta escolhendo a plataforma, então o
      assistente lista organizações, planos e usuários e não tem ferramenta que altere algo nem
      que leia clientes de uma organização.
- [ ] Dado o proprietário sem 2FA, ou alguém do suporte da plataforma, quando tenta a mesma
      conexão, então a opção não aparece.
- [ ] Dado o roteiro manual, quando executado no Claude, no ChatGPT e no Grok, então os três
      conectam, listam as ferramentas da conexão e concluem uma consulta e uma edição confirmada.
- [ ] Dado o módulo removido (pasta e linha de registro), quando rodam lint, typecheck e testes,
      então tudo passa.

## Riscos e dependências

- **Biblioteca de autenticação:** o servidor de autorização vem de plugins do Better Auth, que
  mudam a cada versão menor. O NexWei precisou prender versões exatas. A primeira fase é um
  inventário sem código de produto, que prova o fluxo na versão instalada antes de qualquer tabela.
- **Aplicativos mudam:** Claude, ChatGPT e Grok alteram exigências de conexão sem aviso (forma de
  identificar o aplicativo, planos em que o recurso existe, limites). O guia tem data, e o roteiro
  manual é refeito antes de cada versão do template.
- **Grok pouco documentado:** Claude e ChatGPT publicam o que exigem; o Grok, quase nada (como se
  identifica, para onde retorna, que versão do protocolo fala). O que a SPEC diz sobre ele vem de
  relatos e só fecha com teste real (P6). É o aplicativo com mais chance de atrasar.
- **Falha aberta entre a biblioteca e o ChatGPT:** há um defeito registrado no Better Auth em que a
  conexão do ChatGPT falha em algumas versões. O NexWei conecta o ChatGPT em versão mais antiga. A
  primeira fase escolhe a versão em que os dois passam.
- **Injeção de prompt:** nenhuma defesa de texto é garantia. A defesa estrutural é não existir
  ferramenta de saída e a exclusão depender do clique da pessoa na tela; o resto reduz, não
  elimina.
- **Confirmação não prova leitura humana:** o assistente pode encadear as duas etapas sozinho. Por
  isso as ações que não toleram esse risco ficam fora ou, no caso da exclusão, não usam código:
  passam pela aprovação na tela. A aprovação do próprio aplicativo é a segunda camada.
- **Aprovar sem ler:** a exclusão depende de a pessoa ler o que aprova. A tela mostra o registro
  e o impacto, um pedido por vez, sem "aprovar todos". É o mesmo risco do diálogo de exclusão que
  já existe.
- **Conexão da plataforma:** mesmo só de leitura, ela manda a um fornecedor de IA a lista de
  organizações e de contas. Por isso nasce desligada, pede 2FA e tem termo próprio.
- **LGPD:** o termo do template é um ponto de partida. Quem publica um produto precisa de parecer
  jurídico sobre enviar dados de clientes a fornecedores de IA fora do Brasil.
- **Peso da lista de ferramentas:** cresce com cada ferramenta nova do projeto derivado. O teto
  travado por teste evita a surpresa, e mudar o teto é decisão registrada.
- **Dependência:** nenhuma feature em andamento bloqueia esta. A caixa de entrada, os canais e o
  cadastro CRM, que as ferramentas leem, estão entregues.

## Decisões do proprietário

Respondidas em 2026-12-24.

- **P1. Portal:** **fora do MCP.** Só a equipe da organização conecta. O cliente ou lead tem pouco
  a consultar, e a conta do portal é outra instância de autenticação.
- **P2. MCP do proprietário da plataforma:** **leitura da administração já na primeira versão.**
  Um conjunto só de consulta (organizações, planos, usuários), com 2FA obrigatório e sem alcançar
  os clientes dos owners. Nenhuma escrita.
- **P3. Escrita na primeira versão:** **edição leve e exclusão.** Consulta e edição de baixo risco
  (criar e atualizar cliente, etiquetas e campos no cliente, organizar o atendimento), com a
  edição desligada por padrão; e exclusão de registros, com confirmação reforçada fora do alcance
  do modelo. A SPEC resolve isso com aprovação da pessoa na tela do Bizu, para cliente, etiqueta e
  campo adicional (desenho confirmado pelo proprietário em 2026-12-24: exclusão só pelo clique da
  pessoa na tela). Configurar (criar etiqueta e campo, renomear número) fica na fase seguinte.
  Seguem fora, sem spec própria: enviar WhatsApp ou e-mail, convites, cobrança, exclusões da LGPD,
  personificação e segredos.
- **P4. Plano:** **feature e limite, nos três planos.** A feature `mcp` diz se a organização pode
  ligar; o limite `mcp_connections` diz quantas conexões vivas ela tem. Os três planos de exemplo
  trazem a feature, com limites crescentes.
- **P5. Nome da pasta:** `docs/specs/mcp/` (padrão; não foi perguntado, e pode ser trocado).

## Perguntas em aberto

- **P6. Se o Grok só conectar por registro automático de aplicativo, aceitamos?** Surgiu na
  pesquisa de 2026-12-24. Claude e ChatGPT se identificam por um documento publicado no próprio
  site, o que permite a lista fechada do RF-15. A página oficial do Grok não diz como ele se
  identifica, e os relatos são de registro automático, em que o aplicativo se cadastra sozinho no
  servidor. Recomendação: **decidir depois da primeira fase**, que liga um conector de teste no
  Grok e registra o que ele faz. Se for mesmo registro automático: **aceitar de forma restrita**,
  desligado por padrão, valendo só para retorno em endereço da lista do proprietário
  (`grok.com`), com aviso na tela de autorização. A alternativa é publicar a primeira versão com
  Claude e ChatGPT e deixar o Grok documentado como pendente.
