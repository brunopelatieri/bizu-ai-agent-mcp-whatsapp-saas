# SPEC: interface do assistente

- **Parte de:** `docs/specs/assistant-chat/spec.md`
- **Pasta:** `src/components/ai-chat/`. Decisão PC6: interface própria, sobre o `useChat` do AI
  SDK e os componentes do projeto (`src/components/ui/`, `@base-ui/react`, Tailwind 4).
- **(agentes)** `message.tsx`, `markdown.tsx`, `tool-card.tsx` e `tool-cards/` passam a morar em
  `src/components/ai/`, de onde o chat e as telas dos agentes os importam. O comportamento
  descrito aqui não muda, e o teste de arquitetura aceita as duas pastas.
- **Regras do projeto que valem aqui:** áreas autenticadas client-only, sem `loader`; dados por
  TanStack Query e `apiFetch`; schemas de `src/lib/schemas/`; tokens de design de
  `tech/09-tema-css.md`, sem cor fixa.

## Telas

| Tela | Rota de tela | Arquivo | Quem vê |
|---|---|---|---|
| Painel lateral do assistente | em toda página de `/app` e de `/admin` | `ai-chat/panel.tsx`, montado no `AppLayout` e no `AdminLayout` | Quem tem `ai_chat:use` com a organização ligada; no `/admin`, `platform_owner` com 2FA e o interruptor ligado |
| Assistente (página) | `/app/assistente`, `/app/assistente/:threadId` | `routes/app.assistant.tsx` | idem |
| Assistente da administração | `/admin/assistente`, `…/:threadId` | `routes/admin/assistant.tsx` | idem (plataforma) |
| Assistente do portal | `/portal/assistente` | `routes/portal/assistant.tsx` | Cliente `active`, com o chat do portal ligado |
| IA (configuração da organização) | `/app/configuracoes/ia` | `routes/app.settings.ai.tsx` | `ai_chat:manage` (owner) |
| IA (plataforma) | `/admin/ia` | `routes/admin/ai.tsx` | `platform_owner`; uso e custo também para `platform_support` |

Menus (`src/lib/constants/*-nav.ts`): "Assistente" em `appMainNav`, `adminMainNav` e `portalNav`; "IA"
em `settings-nav.tsx` e no menu de configurações do `/admin`. Todos condicionados ao campo `ai` de
`/api/me` (ou `/api/portal/me`): sem o módulo, somem. O rótulo "Assistente" ao lado de
"Assistentes" (a tela do MCP) é a pergunta QC1.

## Componentes

```text
src/components/ai-chat/
  index.ts                 // as únicas exportações que o resto do app importa (todas por React.lazy)
  launcher.tsx             // o botão na barra superior; abre o painel
  panel.tsx                // Sheet lateral: cabeçalho, conversa, composer
  page.tsx                 // página: lista de conversas + conversa
  thread-list.tsx          // lista, busca, arquivadas
  thread-view.tsx          // rolagem, mensagens, estado vazio
  message.tsx              // uma mensagem (pessoa ou assistente)
  markdown.tsx             // renderização segura da resposta
  composer.tsx             // caixa de texto, enviar, parar, modelo, anexar
  model-picker.tsx
  tool-card.tsx            // cartão genérico de ferramenta, pelos estados
  tool-cards/confirm.tsx   // confirmação (antes e depois)
  tool-cards/approval.tsx  // aprovação de exclusão
  notice-gate.tsx          // aviso de primeira utilização
  status-line.tsx          // região anunciada ao leitor de tela
  use-ai-chat.ts           // useChat + transporte + estado da conversa
  use-screen-context.ts    // tipo e id do registro aberto
  store.ts                 // zustand: painel aberto, conversa ativa, instâncias de chat vivas
  labels.ts                // todos os textos em pt-BR
  settings/                // tela da organização
  admin/                   // tela da plataforma
```

Só esta pasta importa `@ai-sdk/react`, `react-markdown` e `remark-gfm` (teste de arquitetura).
`launcher.tsx` é pequeno e entra no pacote principal; o resto é carregado no primeiro clique.

### `use-ai-chat.ts`

- `useChat` com `DefaultChatTransport` apontando para `/api/ai/chat` (ou a rota da superfície) e
  `prepareSendMessagesRequest` devolvendo `{ threadId, kind, message, screen }`: só a mensagem
  nova (C13). Passa por `fetch` com `credentials: "same-origin"`; os erros antes do stream chegam
  como JSON e viram `ApiError`, como em `apiFetch`.
- Mensagens iniciais: `GET /api/ai/threads/:id`, por TanStack Query. Depois de cada turno a lista
  de conversas é invalidada.
- **O stream sobrevive à navegação:** as instâncias de chat ficam em `store.ts` (fora da árvore de
  rotas), por id de conversa. Trocar de página dentro do `/app` não desmonta o chat; fechar o
  painel também não.
- **Recarregar a página:** não há instância. A tela lê a conversa; com `activeTurn: true` mostra
  "respondendo" e consulta de novo a cada 2 s (`refetchInterval`) até a mensagem final (C17).
- **Continuação:** depois de confirmar ou aprovar, dispara `kind: "continue"`, com
  `sendMessage(undefined, { body: { kind: "continue" } })` (conferido na AC0).
- **Parar:** chama `POST …/stop` e depois `stop()` do `useChat`. Só o `stop()` cortaria a leitura
  no navegador e deixaria o servidor rodando.

### `markdown.tsx` (C26)

`react-markdown` com `remark-gfm`, e nada mais:

- Sem `rehype-raw`: HTML vira texto.
- **Imagem não é renderizada**: o componente de `img` devolve o texto alternativo e o endereço
  como texto. A CSP do app aceita imagem de qualquer `https:`, e uma imagem com dado na URL é o
  canal clássico de exfiltração por injeção de prompt.
- Link: **só o interno é clicável** (caminho relativo ou a própria origem, pela navegação do
  app). Endereço externo aparece **inteiro, como texto**, com botão de copiar (PC11): mostrar só
  o host esconderia a query, e é nela que um texto injetado põe o dado. Vale também para o
  endereço que o `remark-gfm` transforma em link sozinho. `javascript:`, `data:` e os demais
  esquemas viram texto.
- Bloco de código com botão de copiar; tabela com rolagem horizontal própria.
- Durante o streaming o texto é reprocessado a cada pedaço, limitado por `requestAnimationFrame`;
  markdown incompleto (cerca de código aberta) é exibido sem piscar. Se a medição da AC2 mostrar
  custo alto em respostas longas, entra memoização por bloco (a ideia do `streamdown`, sem a
  dependência).

### Cartões de ferramenta (`tool-card.tsx`)

Cada chamada de ferramenta é uma parte da mensagem. O cartão é escolhido pelo **nome da
ferramenta**, numa tabela fechada, com um cartão genérico para o resto (ideia do `render` por
ferramenta do CopilotKit; o modelo nunca escolhe componente).

| Estado da parte | O que aparece |
|---|---|
| Chamando | "Consultando clientes…", com o título da ferramenta (do catálogo, em pt-BR) |
| Concluída, consulta | Linha recolhida "Consultou clientes"; abre para ver o que foi pedido (argumentos legíveis), nunca o JSON do resultado |
| Escrita confirmada e executada | "Criou o cliente Fulano", com o link da tela do registro (endereço montado pelo app, pelo id) |
| Confirmação pendente (toda escrita, C31) | Cartão com o resumo (antes e depois; em criar e acrescentar, o que será feito) e **Confirmar** / **Cancelar** |
| Aprovação pendente | Cartão de exclusão: o registro lido agora, o que sai junto, **Excluir** / **Recusar** |
| Confirmada, aprovada, cancelada, recusada, vencida, falhou | O mesmo cartão, sem botões, com o desfecho e quem decidiu |
| Desfecho desconhecido (o servidor caiu no meio) | O mesmo cartão, com "não foi possível confirmar se a alteração foi feita; confira o registro" e o link da tela do registro |
| Erro ou recusa | A dica do código (`sem_permissao`, `limite_do_plano`…), em texto para a pessoa |

- Os botões dos cartões pendentes só existem na **última** mensagem e somem quando a pessoa
  escreve outra coisa (o pedido é cancelado no servidor, `spec-conversa.md`).
- O cartão de exclusão busca o registro pela rota de sempre (`GET /api/customers/:id`…) na hora de
  desenhar. O texto do resumo vindo do modelo **não** é a fonte do nome nem do impacto.
- Botão de exclusão usa a variante destrutiva e nunca recebe o foco sozinho.
- Texto de terceiros no cartão é texto puro: nunca passa pelo `markdown.tsx`.

### `composer.tsx`

- `Textarea` que cresce até 8 linhas. **Enter** envia, **Shift+Enter** quebra a linha; durante
  composição de IME (`isComposing`) o Enter não envia. No celular, Enter quebra a linha e o envio
  é pelo botão.
- Contador a partir de 80% de `AI_MAX_INPUT_CHARS`; acima do teto, enviar fica desligado.
- Enquanto responde, o botão vira **Parar**. **Esc** para a resposta quando o foco está no
  composer.
- Seletor de modelo (se a organização permite): rótulo do catálogo e ícones do que o modelo sabe
  (ferramentas, imagem, PDF). Modelo sem ferramentas mostra o aviso "este modelo só conversa".
- Anexar (AC9): botão, arrastar e colar; miniatura com remover; estado de envio por arquivo.
- Rodapé fixo e discreto: "Respostas geradas por IA podem conter erros."

## Estados

| Estado | Tela |
|---|---|
| Módulo desligado, organização desligada ou sem permissão | O botão e as rotas de tela não existem (rota de tela aberta à mão: "não encontrado") |
| Primeiro uso | `notice-gate.tsx`: o aviso de uso de IA, com **Entendi** (grava o aceite) |
| Sem conversa | Estado vazio com três sugestões, tiradas das áreas ligadas ("Quais conversas estão sem resposta?") |
| Enviando | Mensagem da pessoa aparece na hora; composer travado |
| Pensando | Três pontos, com `prefers-reduced-motion` respeitado (vira texto "Pensando…") |
| Respondendo | Texto em streaming; rolagem acompanha só se a pessoa está no fim |
| Ferramenta em uso | Cartão "Consultando…" |
| Confirmação ou aprovação pendente | Cartão com botões; composer liberado |
| Parado | Texto recebido, com a marca "Resposta interrompida" |
| Erro | Linha de erro com o texto do código (`spec-modelo.md`) e **Tentar de novo**, quando faz sentido |
| Limite do plano | Aviso com o uso do mês; para o owner, os caminhos (mudar de plano, cadastrar chave própria) |
| Teto diário | "O assistente volta amanhã" |
| IA não configurada | Para o owner e o proprietário: o que falta (modelo, chave), com o link da tela de gestão. Para os demais: "A IA ainda não foi configurada" |
| Somente leitura | Histórico legível; composer desligado com o motivo |
| Turno em curso ao reabrir | "Respondendo…", com atualização automática |
| Conversa cheia | Composer desligado: "Comece uma conversa nova" |

## Acessibilidade

- A lista de mensagens é `role="log"` com `aria-live="polite"` e `aria-busy` durante o streaming.
  O leitor de tela **não** lê pedaço por pedaço: `status-line.tsx` anuncia "Assistente
  respondendo" no início e a resposta inteira no fim. (Nenhuma das referências estudadas tem
  isto pronto.)
- Cartões pendentes anunciam em `aria-live="assertive"` uma vez: "O assistente pede confirmação".
- Teclado em tudo: abrir o painel (atalho `Ctrl`/`Cmd` + `J`, configurável em `labels.ts`),
  navegar a lista de conversas, enviar, parar, confirmar. Foco visível pelos tokens do tema.
- Abrir o painel leva o foco ao composer; fechar devolve o foco ao botão. O painel é um `Sheet`
  do projeto (`@base-ui/react`), que já prende o foco e fecha com Esc.
- Depois de um clique em Confirmar ou Excluir, o foco vai para o desfecho, não para o topo.
- Rótulos acessíveis em todo botão de ícone; contraste pelos tokens; alvos de toque de 44 px.
- `prefers-reduced-motion`: sem animação de pontos nem rolagem suave.

## Tema, layout e textos

- Só tokens do tema (`bg-background`, `text-muted-foreground`…): modo escuro sem trabalho extra.
  Nenhum componente novo em `src/components/ui/` é obrigatório; se faltar um (por exemplo
  `scroll-area`), entra pelo padrão de `tech/12-shadcn-ui.md`.
- Painel: `Sheet` à direita, 420 px no desktop e tela cheia abaixo de `md`. Página: duas colunas
  (lista de 280 px e conversa), com a lista virando gaveta no celular.
- A mensagem da pessoa à direita, em bloco; a do assistente à esquerda, sem balão, com largura de
  leitura (até 72 caracteres).
- Todos os textos em `labels.ts`, em português do Brasil, inclusive os dos códigos de erro. É o
  único arquivo que um projeto derivado edita para mudar o tom ou traduzir.
- Datas pelo formatador que o app já usa; nada de biblioteca nova.

## Telas de gestão

### `/app/configuracoes/ia` (owner)

1. **Ligar o assistente:** interruptor, com o termo vigente e o aceite. Mostra o plano: se a
   feature existe e o limite do mês.
2. **O que o assistente pode:** áreas (conjuntos), o interruptor de dados de clientes, criar e
   editar, pedir exclusão. Ligar qualquer um dos três pede a senha (`confirmIdentity`), assim como ligar o assistente e o
   chat do portal.
3. **Modelo:** padrão da organização e se a equipe pode trocar.
4. **Instruções da organização:** campo de texto, com contador e exemplo.
5. **Chave própria:** por provedor, situação e os quatro últimos caracteres; cadastrar, trocar,
   remover. Aviso de chave inválida no topo.
6. **Uso:** mensagens do mês contra o limite, por pessoa (contagem), e a atividade das
   ferramentas via assistente.
7. **Portal** (AC8): interruptor, instruções, modelo, limite por cliente e teto mensal, com o
   aviso de que clientes de fora passam a gastar a cota.

### `/admin/ia` (plataforma)

1. **Provedores:** os registrados e se a chave da plataforma existe. Sem campo de chave: ela é
   variável de ambiente.
2. **Modelos:** tabela do catálogo; criar, editar, desligar, padrão, reserva, preços.
3. **Uso e custo:** hoje contra o teto diário; por organização e por dia; modelos mais usados.
4. **Assistente da administração:** interruptor e termo da plataforma.

As duas telas seguem os cartões e formulários que o projeto já usa (`react-hook-form` com o schema
Zod compartilhado), sem componente novo de formulário.

## Porta de troca

A interface conversa com o servidor pelo protocolo de stream de UI do AI SDK. Um projeto derivado
que preferir o assistant-ui troca só `src/components/ai-chat/` (o `useChatRuntime` dele fala o
mesmo protocolo), mantendo a regra C13 no transporte. O servidor não muda.
