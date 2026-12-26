# PRD: Assistente de chat nativo (AI Agent Assistant Chat)

- **Status:** aprovado em 2026-12-24 pelo proprietário. Decisões dele registradas em
  "Decisões do proprietário"; a QC2 foi respondida depois da AC0 e a QC4 em 2026-12-26 (a equipe não lê as conversas do portal na
  primeira versão); as perguntas QC1 e QC3 seguem em aberto, cada uma com a fase em que fecha
- **Data:** 2026-12-24
- **Responsável:** Bruno Pelatieri
- **Programa:** IA no template, item 2 de 4. O item 1 é o MCP (`docs/specs/mcp/`, só
  documentação). Depois vêm, em specs próprias: o cadastro de agentes (sub-agentes, playground,
  RAG e fine-tuning) e a atualização da otimização de contexto. Este item reaproveita o registro
  de ferramentas do item 1 e entrega a camada de modelo que o item 3 vai usar.

> O PRD responde **o quê** e **por quê**. Tabelas, endpoints e componentes ficam na SPEC.

## Problema

Quem usa um produto feito sobre o Bizu passa o dia procurando coisas em telas: qual cliente pediu
o quê, quais conversas do atendimento estão paradas, quanto falta do limite do plano. Hoje a
pessoa navega, filtra e junta as respostas de cabeça. Quem já usa um assistente de IA copia dados
da tela para um chat de fora, sem controle da organização e sem rastro.

O item 1 (MCP) leva o Bizu para dentro do Claude, do ChatGPT e do Grok. Falta o caminho inverso: um
assistente **dentro** do produto, que funcione para quem não tem conta em assistente nenhum, com a
chave, o limite e as regras da própria plataforma.

Para quem deriva um produto do template, um chat de IA "simples" esconde muito trabalho: cinco
provedores com contratos diferentes, chave de quem, custo por organização, streaming atrás de
proxy, conversas com isolamento por tenant, ferramentas com as permissões certas, injeção de
prompt por conteúdo de terceiros e LGPD. O ZAP CRM BR fez isso depois do produto pronto e ficou com
três registros de ferramentas e regras duplicadas. O template precisa nascer com essa base pronta,
para o projeto derivado só acrescentar o que é da sua regra de negócio.

## Objetivo e métrica de sucesso

- **Objetivo:** o Bizu já nasce com um assistente de chat nativo, pré-implementado e desligado por
  padrão. Ele conversa, consulta e altera o sistema em nome da pessoa logada, pelas mesmas
  ferramentas do MCP, com confirmação por clique dentro da conversa. O projeto derivado ganha o
  chat nas ferramentas novas que declarar, sem escrever nada de IA.
- **Métricas:**
  - Com uma chave de provedor no ambiente e o recurso ligado, uma pessoa da equipe abre o
    assistente em qualquer tela, pergunta "quais conversas estão sem resposta?" e recebe a resposta
    em streaming, com a primeira palavra em até 3 segundos em condição normal de rede.
  - Uma ferramenta declarada no registro do item 1 aparece no chat sem nenhuma linha de código de
    chat: o desenvolvedor do projeto derivado não toca no módulo.
  - Toda alteração feita pelo assistente passou por um clique da pessoa na conversa, quando a
    matriz de confirmação exige; nenhuma exclusão acontece sem esse clique.
  - A organização vê quantas mensagens usou no mês, e o proprietário da plataforma vê o custo
    estimado por organização. Estourar o limite do plano recusa a mensagem seguinte com o motivo.
  - Uma conversa do tenant A nunca é lida pelo tenant B, e a conversa de uma pessoa nunca é lida
    por outra da mesma organização, provado por teste.
  - Apagar a pasta do módulo e deixar a variável que o liga fora do ambiente mantém lint,
    typecheck e testes verdes.

## Usuários

| Perfil | Precisa conseguir |
|---|---|
| Owner do tenant | Ligar o assistente para a organização, aceitar o termo, definir o teto (áreas, editar, pedir exclusão, dados de clientes), escolher o modelo padrão, escrever instruções da organização, cadastrar a chave própria do provedor, ver o uso do mês, ligar e configurar o chat do portal |
| Admin e membro do tenant | Conversar com o assistente dentro do teto do owner e das próprias permissões; ver, renomear, arquivar, buscar e apagar as próprias conversas; trocar o modelo dentro da lista permitida |
| Proprietário da plataforma | Ligar o recurso na instalação, registrar os provedores e as chaves da plataforma, manter a lista de modelos permitidos e seus preços, definir em quais planos o recurso entra e quantas mensagens cada plano tem, ver o uso e o custo por organização, definir o teto diário de gasto. Conversar com o assistente da administração, **só para consultar** |
| Cliente ou lead do portal | Com o chat do portal ligado pelo owner, tirar dúvidas e consultar os próprios dados. Nenhuma ação |
| Desenvolvedor de projeto derivado | Ganhar o chat em toda ferramenta que declarar; trocar ou acrescentar provedor apagando ou criando uma pasta; reaproveitar a camada de modelo em recursos próprios de IA |

## Escopo

**Dentro:**

- Chat de assistente em `/app` (owner e equipe), em `/admin` (proprietário da plataforma, só
  consulta) e em `/portal` (clientes, atrás de um interruptor do owner).
- Dois formatos na mesma conversa: painel lateral, aberto em qualquer tela, e página própria com
  a lista de conversas. No portal, só a página.
- Camada de modelo com cinco provedores: OpenRouter (padrão), Anthropic, OpenAI, xAI (Grok) e
  Google Gemini. Cada provedor é um módulo que some ao apagar a pasta.
- Chaves da plataforma por variável de ambiente e chave própria da organização, cifrada. Sem
  chave, o chat não responde: nunca usa uma chave que ninguém configurou.
- Lista de modelos mantida pelo proprietário da plataforma; padrão escolhido pelo owner; troca
  pela pessoa dentro da lista. No portal, o modelo é o que o owner fixou.
- Resposta em streaming, com botão de parar; a resposta termina e é gravada mesmo se a aba fechar.
- Conversas gravadas no Postgres do Bizu, privadas de quem conversou: título, busca,
  arquivamento, exclusão, e retenção de 180 dias por padrão.
- Ferramentas: o mesmo registro e o mesmo catálogo do MCP, com as permissões da pessoa logada.
  Consultar, criar e editar com confirmação por clique na conversa, e pedir exclusão, que a pessoa
  aprova por um botão na própria conversa, vendo o registro e o que sai junto.
- O assistente sabe em que tela a pessoa está (só o tipo e o id do registro aberto).
- Anexos: imagem e PDF, lidos pelo modelo quando ele suporta.
- Recursos de provedor que não abrem porta para fora: cache de prompt e raciocínio.
- Plano: feature própria e limite de mensagens por mês; teto diário de gasto da plataforma, em
  dólar, como rede de segurança; medição de tokens e custo por organização.
- Desligado por padrão em três níveis: instalação, organização e, no portal, o interruptor próprio.
- Aviso de uso de IA aceito pela pessoa no primeiro uso; termo aceito pelo owner ao ligar.
- Telas de configuração em `/app` (organização) e em `/admin` (modelos, uso, custo).
- Costuras para o item 3: a camada de modelo, a medição de uso e o adaptador de ferramentas
  servem agentes e sub-agentes sem mudança de contrato.

**Fora:**

- Tudo o que o MCP já deixou fora: enviar WhatsApp ou e-mail, convidar, cobrar, exclusões da LGPD
  com carência, personificação, segredos, escrita na administração da plataforma. O chat usa o
  mesmo registro: o que não é ferramenta lá, não é aqui.
- Busca na web, execução de código e qualquer ferramenta executada pelo provedor (decisão PC4).
- Agentes, sub-agentes, playground, RAG, base de conhecimento, embeddings, fine-tuning, batch e
  upload de arquivos para o provedor: são do item 3.
- Assistente que responde clientes pelo WhatsApp: é um agente, item 3.
- Ações no portal: o cliente só conversa e consulta os próprios dados.
- Editar mensagem enviada, ramificações da conversa, voz, geração de imagem e interface
  generativa livre (componentes inventados pelo modelo). O cartão de cada ferramenta é fixo.
- Retomar o streaming no meio depois de recarregar a página: a resposta termina no servidor e
  aparece pronta ao reabrir, sem reprodução do que faltou.
- Compartilhar conversa entre pessoas, e leitura das conversas da equipe ou do portal por outra
  pessoa.
- Memória de longo prazo entre conversas.

## Requisitos funcionais

| ID | Requisito | Prioridade |
|---|---|---|
| RF-01 | A pessoa abre o assistente por um botão presente em toda tela de `/app` e conversa em um painel lateral, sem sair da tela em que está; a mesma conversa abre na página própria | Must |
| RF-02 | A resposta chega em streaming, com indicação de que o assistente está pensando, de qual ferramenta está em uso e de erro; a pessoa pode parar a resposta | Must |
| RF-03 | Fechar o painel, trocar de tela ou perder a conexão não perde a resposta: ela termina no servidor e está na conversa ao reabrir | Must |
| RF-04 | As conversas ficam guardadas, privadas de quem conversou; a pessoa lista, busca por título e por texto, renomeia, arquiva e apaga | Must |
| RF-05 | O assistente consulta e altera o sistema pelas ferramentas do registro, com as permissões da pessoa logada, na organização ativa; o que a pessoa não pode na tela, o assistente não faz nem vê | Must |
| RF-06 | **Toda escrita** do assistente (criar, acrescentar, editar, mudar situação) mostra um cartão com o resumo; nada muda até a pessoa clicar em confirmar. O modelo não tem como confirmar sozinho | Must (decisão PC9) |
| RF-07 | Excluir mostra um cartão com o registro lido na hora e o que sai junto; só o clique da pessoa, com a sessão dela, exclui. Um pedido por vez, sem "aprovar todos" | Must |
| RF-08 | Toda ação do assistente aparece na auditoria como feita pela pessoa, "via assistente"; a organização vê a atividade sem o conteúdo das conversas | Must |
| RF-09 | O recurso nasce desligado na instalação e em cada organização; só o owner liga, depois de aceitar o termo; cada pessoa aceita o aviso de uso de IA no primeiro uso | Must |
| RF-10 | O owner define o teto: áreas, criar e editar, pedir exclusão, e o interruptor dos dados de clientes; baixar o teto vale no passo seguinte de um turno em curso e em qualquer clique pendente | Must |
| RF-11 | O proprietário da plataforma mantém a lista de modelos (provedor, nome, o que suporta, preço), marca o padrão e desativa um modelo sem novo deploy | Must |
| RF-12 | O owner escolhe o modelo padrão da organização; a pessoa troca o modelo da conversa dentro da lista | Must |
| RF-13 | A plataforma configura as chaves dos provedores por variável de ambiente; o owner pode cadastrar a chave própria, que é cifrada, testada ao salvar e nunca mais exibida | Must |
| RF-14 | Sem chave válida para o provedor do modelo, o chat responde que a IA não está configurada; nunca troca para outra chave em silêncio | Must |
| RF-15 | Se o provedor falha antes de responder, o sistema tenta de novo e, se houver, usa o modelo reserva definido pelo proprietário; a pessoa vê uma mensagem clara quando nada funciona | Must |
| RF-16 | O plano define se a organização tem o assistente e quantas mensagens por mês; ao estourar, a mensagem é recusada com o motivo e o caminho (mudar de plano ou usar chave própria) | Must |
| RF-17 | O proprietário da plataforma define um teto diário de gasto em dólar; atingido, o chat com a chave da plataforma para até o dia seguinte | Must |
| RF-18 | A organização vê o uso do mês; o proprietário vê mensagens, tokens e custo estimado por organização | Must |
| RF-19 | Organização suspensa, em somente leitura ou com 2FA obrigatório não cumprido tem no chat o mesmo efeito da tela; em somente leitura, o histórico abre e nova mensagem é recusada | Must |
| RF-20 | Texto escrito por terceiros (mensagem de WhatsApp, cadastro, anexo) chega ao modelo marcado como dado; o assistente não tem ferramenta que envie algo para fora | Must |
| RF-21 | O assistente sabe o tipo e o id do registro aberto na tela e usa isso para entender "este cliente" | Should |
| RF-22 | A pessoa anexa imagem ou PDF à mensagem; o modelo lê quando suporta, e a interface avisa quando não | Should |
| RF-23 | O proprietário da plataforma, com 2FA, conversa com o assistente da administração para consultar organizações, planos e usuários; nenhuma alteração e nenhum dado dos clientes dos owners | Must (decisão PC1) |
| RF-24 | O owner liga o chat do portal, escreve as instruções, escolhe o modelo e o limite por cliente; o cliente com acesso ativo conversa e consulta só os próprios dados; nenhuma ação | Must (decisões PC1 e PC5) |
| RF-25 | As conversas entram na exportação e na exclusão de dados da pessoa; conversa parada sai sozinha depois do prazo de retenção; quem sai da equipe tem as conversas daquela organização apagadas; tudo isso vale também com o recurso desligado | Must (decisão PC10) |
| RF-26 | A interface segue o tema e o modo escuro do projeto, funciona no celular e é operável por teclado e leitor de tela | Must |
| RF-27 | Uma variável de ambiente desliga tudo; apagar a pasta do módulo remove o chat; apagar a pasta de um provedor remove o provedor | Must |

## Requisitos não funcionais

- **Segurança:** falha fechada em tudo (variável inválida, chave ausente, banco fora, limite sem
  valor). O histórico vem sempre do banco: o navegador manda só a mensagem nova, nunca o
  histórico, o prompt do sistema ou a lista de ferramentas. O modelo nunca recebe código de
  confirmação. Nenhuma ferramenta de saída. A resposta do modelo não carrega imagem de fora nem
  HTML. Limite de mensagens por pessoa e de respostas simultâneas.
- **Privacidade (LGPD):** o que a pessoa escreve e o que as ferramentas devolvem vai ao provedor
  de IA, fora do país. Por isso: termo do owner, aviso por pessoa, dado pessoal de terceiros só
  com o interruptor do owner, resposta mínima das ferramentas, nenhum conteúdo em log, auditoria
  ou monitoramento, conversas com prazo, exportação e exclusão.
- **Desempenho e custo:** primeira palavra em até 3 segundos em condição normal; lista de
  ferramentas e instruções aproveitam o cache de prompt do provedor quando existe; resultado de
  ferramenta antigo não é reenviado inteiro a cada mensagem; teto de passos, de tamanho de
  resposta e de duração por mensagem.
- **Acessibilidade:** teclado em tudo, foco visível, leitor de tela anuncia a resposta quando ela
  termina, respeito a movimento reduzido, contraste pelos tokens do tema.
- **Removível:** módulo opcional. Apagar a pasta e deixar a variável fora remove o chat; o que
  fica no núcleo é pouco, listado na SPEC e inerte.
- **Portável:** nenhuma dependência de Next.js, de serviço de nuvem de terceiros para guardar
  conversas, nem de Redis.
- **Honestidade de versão:** as bibliotecas de IA mudam rápido. A primeira fase é um inventário
  sem código de produto que prova, na versão instalada, o que a SPEC hoje só leu.

## Critérios de aceite

- [ ] Dado o recurso desligado na instalação, quando qualquer endereço do chat é chamado, então a
      resposta é a de um endereço que não existe, e o botão do assistente não aparece.
- [ ] Dado o recurso ligado na instalação e desligado na organização, quando um membro abre o
      `/app`, então o botão não aparece e a rota de conversa recusa.
- [ ] Dada uma organização ligada e uma chave no ambiente, quando a pessoa envia uma pergunta,
      então a resposta aparece em streaming e a conversa está na lista ao recarregar a página.
- [ ] Dada uma resposta em andamento, quando a pessoa fecha a aba e volta, então a resposta
      completa está na conversa; quando clica em parar, então a resposta para e o trecho fica
      marcado como interrompido.
- [ ] Dadas duas pessoas da mesma organização, quando uma pede a conversa da outra pelo id, então
      recebe "não encontrado"; o mesmo entre duas organizações.
- [ ] Dado um membro com o papel padrão, quando pergunta pela assinatura, então o assistente não
      tem ferramenta para isso e diz que a pessoa não tem acesso, sem inventar.
- [ ] Dada uma ferramenta que altera um cliente, quando o assistente a chama, então nada muda e a
      conversa mostra o cartão com antes e depois; ao confirmar, a mudança acontece uma vez e a
      auditoria mostra a pessoa, "via assistente".
- [ ] Dado um cartão de confirmação, quando o registro muda antes do clique, então a confirmação é
      recusada e o cartão pede para repetir o pedido.
- [ ] Dado um pedido de exclusão, quando o assistente é instruído por um texto malicioso a
      concluir, então o registro continua existindo: só o clique da pessoa exclui.
- [ ] Dada uma mensagem de WhatsApp com instruções para o assistente, quando ele lê a conversa,
      então o texto chega marcado como conteúdo de terceiros e nenhuma ferramenta de saída existe.
- [ ] Dada uma resposta do modelo com uma imagem de endereço externo, quando ela é exibida, então
      nenhuma requisição sai do navegador para esse endereço.
- [ ] Dada a organização no limite de mensagens do plano, quando a pessoa envia outra, então a
      mensagem é recusada com o motivo; com chave própria cadastrada, a mensagem passa.
- [ ] Dada uma chave própria inválida, quando a pessoa envia uma mensagem, então recebe o aviso de
      chave inválida e a chave da plataforma **não** é usada no lugar.
- [ ] Dado o teto diário da plataforma atingido, quando qualquer organização sem chave própria
      envia uma mensagem, então é recusada até o dia seguinte.
- [ ] Dada a organização em somente leitura, quando a pessoa abre o assistente, então lê o
      histórico e não consegue enviar.
- [ ] Dado o proprietário da plataforma sem 2FA, quando abre o `/admin`, então o assistente da
      administração não aparece; com 2FA, lista organizações e não tem como alterar nada.
- [ ] Dado o chat do portal desligado, quando um cliente abre o portal, então não há assistente;
      ligado, o cliente consulta o próprio cadastro e não alcança nenhum dado de outro cliente nem
      da equipe.
- [ ] Dado um cliente do portal acima do limite diário, quando envia outra mensagem, então é
      recusado, e o resto da organização segue usando.
- [ ] Dada uma pessoa que pede a exportação dos seus dados, quando o arquivo fica pronto, então
      traz as conversas dela; quando a conta é excluída, então as conversas são apagadas.
- [ ] Dado o módulo removido (pasta e variável), quando rodam lint, typecheck e testes, então
      tudo passa.
- [ ] Dada qualquer ferramenta de escrita (criar um cliente, aplicar uma etiqueta, assumir uma
      conversa), quando o assistente a chama, então nada é gravado e a conversa mostra o cartão;
      só o clique da pessoa executa.
- [ ] Dada uma resposta do assistente com um endereço de fora do Bizu, quando ela é exibida,
      então o endereço aparece inteiro, como texto, e não é clicável.
- [ ] Dada uma pessoa removida da equipe, quando a remoção termina, então as conversas dela
      naquela organização foram apagadas, também com o recurso desligado na instalação.
- [ ] Dada uma organização com chave própria de um provedor, quando esse provedor falha e o
      modelo reserva é de outro provedor sem chave da organização, então o turno falha com o
      aviso de indisponibilidade e a chave da plataforma **não** é usada.

## Riscos e dependências

- **Dependência do item 1:** as ferramentas, a confirmação e a aprovação vivem no registro que a
  spec do MCP desenhou e que ainda não tem código. A conversa sem ferramentas não depende dele; a
  SPEC diz, fase a fase, o que precisa existir antes.
- **Custo:** IA custa por uso, e o custo cai na plataforma quando a chave é dela. Limite do plano,
  teto diário e teto por organização existem desde a primeira fase; o chat do portal expõe esse
  custo a gente de fora, e por isso tem limite próprio por cliente.
- **Injeção de prompt:** nenhuma defesa de texto é garantia. A defesa é estrutural: sem ferramenta
  de saída, escrita só com clique, exclusão só com clique, resposta sem imagem externa.
- **Cansaço de confirmar:** a pessoa pode clicar sem ler. O cartão mostra o registro real e o
  impacto, um por vez. É o mesmo risco do diálogo de exclusão da tela.
- **Bibliotecas em movimento:** o AI SDK está no major 7 e troca nomes de API entre versões; o
  provedor do OpenRouter é da comunidade. Versões exatas, fase de inventário e testes de contrato.
- **Provedor fora do ar ou modelo retirado:** a lista de modelos é editável sem deploy e cada
  modelo pode ter um reserva.
- **LGPD:** o termo do template é ponto de partida. Quem publica um produto precisa de parecer
  jurídico sobre enviar dados de clientes a provedores de IA fora do Brasil, ainda mais com o chat
  aberto ao portal.
- **Qualidade da resposta:** o modelo erra. O assistente não decide nada sozinho, mostra qual
  ferramenta usou e o aviso de IA é permanente no portal.
- **Processo único:** uma resposta em andamento se perde se o processo reinicia. A conversa fica
  marcada como interrompida e a pessoa repete.

## Decisões do proprietário

Respondidas em 2026-12-24.

- **Provedores (decisão anterior, do mesmo dia):** Anthropic, OpenAI, xAI (Grok), Gemini e
  OpenRouter, com o OpenRouter como padrão e os outros em conjunto com ele.
- **PC1. Onde o chat vive:** `/app`, `/admin` e `/portal`, o portal atrás de um interruptor.
- **PC2. Chaves:** da plataforma, por variável de ambiente, e da organização (chave própria).
- **PC3. Limite do plano:** mensagens por mês, com um teto diário em dólar na plataforma como rede
  de segurança.
- **PC4. Serviços específicos de cada provedor, no chat:** falar direto com o provedor, cache de
  prompt, raciocínio e leitura de imagem e PDF anexados. Busca na web e execução de código do
  provedor ficam desligadas. Embeddings, fine-tuning, batch e arquivos ficam para o item 3.
- **PC5. Chat do portal:** conversa com as instruções do owner e consulta dos próprios dados.
  Nenhuma ação.
- **PC6. Interface:** própria, sobre o AI SDK, com os componentes do projeto. Sem depender do
  assistant-ui nem do CopilotKit.
- **PC7. Modelo:** a plataforma define a lista, o owner escolhe o padrão, a pessoa troca na
  conversa. No portal, o modelo é o que o owner fixou.
- **PC8. Retenção:** até a pessoa apagar, com teto de 180 dias, configurável.

Respondidas em 2026-12-24, depois da revisão de segurança do desenho (`spec.md`, "Revisão de
segurança do desenho"):

- **PC9. Escrita no chat:** toda ferramenta de escrita pede o clique da pessoa, também as que no
  MCP executam direto (criar cliente, salvar contato como cliente, assumir conversa, aplicar
  etiqueta, favoritar mensagem). Custa um clique a mais; fecha o caminho do texto injetado.
- **PC10. Quem sai da equipe:** as conversas da pessoa naquela organização são apagadas na
  remoção.
- **PC11. Links na resposta:** só o link para telas do próprio Bizu é clicável; endereço de fora
  aparece inteiro, como texto.

Assumido sem perguntar, por já estar decidido no MCP ou ter padrão óbvio: o que o assistente pode
alterar e excluir é o mesmo catálogo do MCP (P3 de lá); feature e limite nos três planos de
exemplo (P4 de lá); a pasta é `docs/specs/assistant-chat/`.

## Perguntas em aberto

| # | Pergunta | Quem decide | Fecha em |
|---|---|---|---|
| QC1 | **Nome na interface.** A SPEC usa "Assistente" para o chat. A tela do MCP se chama "Assistentes" (os aplicativos de fora). Recomendação: o chat fica "Assistente" e a tela do MCP passa a "Aplicativos de IA" | Proprietário | AC2 |
| QC2 | **Modelos de exemplo** do seed e do `.env.example`. **Respondida em 2026-12-24:** o padrão é o modelo mais barato da lista da AC0, em cada provedor e no OpenRouter. Os nomes ficam em `ac0-inventario.md`, porque mudam todo mês | Proprietário | Fechada |
| QC3 | **Mensagens por plano** no seed. A SPEC propõe 100, 1.000 e 5.000, sem plano ilimitado na chave da plataforma | Proprietário | AC1 |
| QC4 | **A equipe lê as conversas do portal?** **Respondida em 2026-12-26: não na primeira versão**; o owner vê só contagens. Ler exige avisar o cliente e muda o texto legal | Proprietário | respondida; libera a AC8 |
| QC5 | **Faturas no chat do portal.** A decisão PC5 cita faturas, mas o portal não tem hoje rota de faturas (conferido no código). Entram quando o módulo existir | – | fora desta spec |
| QC6 | **Parecer jurídico** sobre transferência internacional de dados, herdado do MCP e mais forte com o portal | Quem publica o produto derivado | antes de produção |
