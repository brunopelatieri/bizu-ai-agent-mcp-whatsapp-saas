# SPEC: referências estudadas, comparação e licenças

- **Parte de:** `docs/specs/assistant-chat/spec.md`
- **Como foi feito:** leitura dos repositórios locais (somente leitura, nada foi alterado neles) e
  das versões publicadas no npm, em 2026-12-24. **Nenhuma biblioteca foi instalada nem executada
  no Bizu** nesta leitura. A AC0 executou depois, em protótipo: `ac0-inventario.md`.
- **Marcações:** **[conferido]** = relido por quem escreveu a spec, no repositório ou no npm;
  **[lido]** = levantado na leitura do repositório, sem segunda conferência; **[não conferido]** =
  ninguém provou.

## Versões no npm em 2026-12-24 [conferido com `npm view`]

| Pacote | Versão | Licença | Observação |
|---|---|---|---|
| `ai` | 7.1.20 | Apache-2.0 | Node 22 ou mais novo, só ESM. O Bizu exige Node 24 |
| `@ai-sdk/react` | 4.0.216 | Apache-2.0 | Depende de `ai`, `swr`, `throttleit` e `@ai-sdk/mcp`; aceita React 19 |
| `@ai-sdk/anthropic` | 4.0.128 | Apache-2.0 | |
| `@ai-sdk/openai` | 4.0.144 | Apache-2.0 | |
| `@ai-sdk/google` | 4.0.149 | Apache-2.0 | |
| `@ai-sdk/xai` | 5.0.70 | Apache-2.0 | |
| `@ai-sdk/openai-compatible` | 3.0.112 | Apache-2.0 | Saída de emergência para o OpenRouter |
| `@openrouter/ai-sdk-provider` | 3.1.0 | Apache-2.0 | Da comunidade; pede `ai ^7.0.0` e `zod ^3.25.76 \|\| ^4.1.8` |
| `react-markdown` / `remark-gfm` | 10.1.0 / 4.0.1 | MIT | |
| `streamdown` | 2.8.4 | Apache-2.0 | Não adotado (ver "Interface") |
| `resumable-stream` | 2.2.13 | ISC | Exige Redis; não adotado (C17) |
| `@assistant-ui/react` | 0.16.0 | MIT | Não adotado |
| `@mastra/core` / `@mastra/memory` | 1.91.0 / 1.45.0 | Apache-2.0, menos `ee/` | Não adotado |
| `@copilotkit/react-core` / `runtime` | 1.93.1 | MIT | Não adotado |

Regra de instalação (AC1): versão **exata**, sem `^`, para `ai`, `@ai-sdk/*` e
`@openrouter/ai-sdk-provider`, todos no mesmo major do `ai`. Subir de major é tarefa própria, com
a AC0 refeita. O Bizu já tem `zod` 4.6.7, `zustand`, TanStack Query, React 19 e React Router 8.

## Comparação

| Critério | AI SDK (Vercel) | Mastra | assistant-ui | CopilotKit |
|---|---|---|---|---|
| O que é | Chamada de modelo, streaming, laço de ferramentas, gancho de chat para React | Framework de agentes sobre o AI SDK: memória, workflows, RAG | Componentes e runtime de interface de chat | Interface e runtime de "copiloto", com protocolo próprio (AG-UI) |
| Cinco provedores | Sim, por pacote; OpenRouter por pacote da comunidade | Sim, por cima do AI SDK | Não se aplica (usa o AI SDK) | Parcial: xAI e OpenRouter só por instância; o agente embutido usa o AI SDK **6** |
| Persistência | Não tem (você grava a `UIMessage`) | Própria: tabelas `mastra_*`, sem `tenant_id`, criadas pelo próprio pacote, fora do Drizzle | Escrita **pelo cliente**, por adaptador ainda `unstable_` | Conversas persistidas e a gaveta de conversas pedem licença ou a plataforma paga |
| Multi-tenant com RLS | Neutro | **Não casa**: sem `tenant_id`, sem `withTenant` | Neutro, mas o cliente escreve o histórico | Não casa |
| Aprovação humana | `toolApproval`, pausa antes do `execute` | Suspende o run e depende de snapshot em storage próprio | Mostra a do AI SDK | **Confia no cliente**: a resposta humana entra como resultado da ferramenta |
| Dependências que brigam com o Bizu | Nenhuma | Traz `hono` próprio, telemetria (PostHog), várias cópias do AI SDK | `radix-ui` (o Bizu usa `@base-ui/react`), store próprio | GraphQL legado, telemetria ligada por padrão, segundo modelo de mensagens |
| Ritmo de quebra | Troca nomes de API entre majors (o 7 deixou obsoletos `system` e `needsApproval`) | Versão menor a cada poucos dias, com quebra dentro da 1.x | 0.x, com quebra na 0.15 | 1.x, com o GraphQL antigo ainda nas dependências |
| Licença | Apache-2.0 | Apache-2.0, **menos as pastas `ee/`** | MIT | MIT, com recursos atrás de licença |
| Encaixe no Bizu | **Adotado** | Não; volta a ser avaliado no item 3 | Não; fica a porta de troca | Não |

### AI SDK: adotado

- Resolve o que é difícil e genérico: os cinco contratos de provedor, o streaming, o laço de
  ferramentas, a contagem de tokens e o gancho do React. Não impõe banco, autenticação nem
  telemetria. [lido]
- O que a leitura mostrou e virou decisão:
  - `instructions` é o campo atual (`system` está obsoleto); `stopWhen` tem padrão de **um
    passo**; `toUIMessageStream` com `createUIMessageStreamResponse` é o caminho atual do
    streaming. [lido, `packages/ai/src/generate-text/stream-text.ts`]
  - Modelo passado como **texto** é resolvido pelo Vercel AI Gateway. [lido,
    `packages/ai/src/model/resolve-model.ts`] Daí a C5.
  - `toolApproval` existe (`'user-approval'`, `'approved'`, `'denied'`) e `needsApproval` está
    obsoleto. [conferido, `packages/ai/src/generate-text/execute-tools-from-stream.ts`] Não é
    usado (C14): pausa antes do `execute`, e ferramenta executada pelo provedor não passa por ele.
  - Não há fallback genérico entre modelos em erro de execução. [lido] Daí a C8, feita na camada
    do Bizu.
  - A documentação recomenda coluna `json` ou `text` para as mensagens, por causa da ordem das
    chaves e do cache de prompt. [lido] Daí a C19.
  - Retomar um stream exige Redis. [lido] Daí a C17.
  - O uso traz `inputTokens`, `inputTokenDetails` (sem cache, leitura de cache, escrita de
    cache), `outputTokens` e `outputTokenDetails` (texto, raciocínio). Não há custo em dinheiro
    genérico. [lido]
  - Há exemplo com Hono em `examples/hono/src/server.ts`. [lido]
- **[não conferido na leitura; respondido na AC0, `ac0-inventario.md`]**: o custo e as opções de privacidade do OpenRouter pelo
  pacote da comunidade (a busca no repositório do AI SDK não achou); o comportamento de
  `c.req.raw.signal` e do corpo da resposta com `@hono/node-server`; o caminho do `useChat` para
  pedido sem mensagem nova; o tamanho do pacote no navegador; o comportamento com React Router 8
  em execução.

### Mastra: não adotado agora

- **Licença, o ponto que decide o que se pode olhar:** Apache-2.0, **exceto todo diretório
  `ee/`**, que é Mastra Enterprise License (produção pede contrato e chave; cópia e
  redistribuição proibidas). Pastas `ee/` achadas: `packages/core/src/auth/ee` (RBAC, ACL),
  `packages/core/src/agent-builder/ee`, `packages/core/src/identity/ee`,
  `packages/core/src/vault/ee` (cofre de credenciais), `packages/editor/src/ee`,
  `packages/playground*/src/ee`. `packages/connect` tem trecho sob Elastic License 2.0. O core
  Apache importa código de `ee/` em execução. [lido] **Regra para todas as fases, e para o item
  3: nada de `ee/` nem de `packages/connect` é copiado, adaptado ou usado como molde.**
- Por que não casa com o chat: memória e threads sem `tenant_id`, com `CREATE TABLE` feito pelo
  pacote e consultas fora do Drizzle; a posse da conversa é checagem de aplicação. Isso contraria
  duas regras inegociáveis do Bizu (Drizzle como única camada de dados; RLS em toda tabela de
  tenant). [lido]
- O que é útil ao item 3, como ideia: sub-agentes, workflows com suspender e retomar, RAG
  (`packages/rag`), avaliadores, estimador de custo, modelo e chave resolvidos por requisição,
  reserva de modelo por lista. Fine-tuning não foi achado. [lido]

### assistant-ui: não adotado; fica a porta

- MIT. Primitivas no npm e componentes estilizados copiados por registry. Exige AI SDK 7. [lido]
- Por que não é a base: o modelo de persistência é **escrita pelo cliente** (o oposto da C13); o
  transporte dele manda `system`, `tools` e `config` do navegador; depende de `radix-ui`; textos
  fixos em inglês; cores fixas em parte dos componentes; não achamos `aria-live` nem
  `role="log"`; série 0.x com quebra recente. [lido]
- O que se aproveita, como ideia: a anatomia (lista, conversa, composer, cartão de ferramenta), o
  cartão de aprovação, o exemplo com React Router 8 (`examples/with-react-router`). **Copiar
  trecho é permitido pela MIT, com atribuição:** se um componente for adaptado, o arquivo leva o
  cabeçalho com a origem, o commit e o aviso de licença, e a origem entra em `docs/context/`.
  Nenhuma cópia está prevista: a spec descreve componentes escritos do zero.
- Estimativa levantada na leitura (palpite, não medição): a interface própria sem ramificações e
  sem anexos custa em torno de uma semana; com anexos e ramificações, três a quatro.

### CopilotKit: não adotado

- MIT, mas conversas persistidas, a gaveta de conversas e a memória pedem licença ou a plataforma
  paga; não há persistência em Postgres. Telemetria ligada por padrão. [lido]
- Aprovação humana confia no navegador: a resposta entra como resultado da ferramenta, e o
  servidor não executa nada depois. É o contrário da C14. [lido]
- Ideias aproveitadas, sem código: contexto da tela enviado ao assistente (aqui, só tipo e id);
  cartão escolhido pelo nome da ferramenta, com estados e um genérico; textos centralizados.

### Projetos irmãos (somente leitura)

- **NexWei:** sem LLM no produto. Dele vem o padrão do SSE atrás de proxy (`X-Accel-Buffering:
  no`, teto de fluxos por pessoa) e todo o núcleo de ferramentas, já registrado na spec do MCP.
- **ZAP CRM BR:** chama os provedores por `fetch`, sem streaming. Dele vêm as lições que viraram
  regra aqui: vaga reivindicada **antes** da chamada (C10); teto diário global e fatia por conta
  (C11); gasto registrado mesmo em falha, e o registro nunca derruba a resposta (C12); OpenRouter
  402 vira "sem crédito"; o corpo de erro do OpenRouter traz identificador e não vai a log;
  roteamento do OpenRouter sem guarda de dados; um neutralizador só; o turno segue depois da
  desconexão (C16). Limites de lá, como ordem de grandeza: 10 por minuto e 40 por dia por pessoa,
  3 passos, 8 mensagens de histórico.

## Interface: por que `react-markdown`

`streamdown` (Apache-2.0) é feito para markdown em streaming, mas traz realce de código, diagramas
e fórmulas, e renderiza imagem. O chat precisa do oposto (C26). `react-markdown` com `remark-gfm`
é pequeno, não renderiza HTML por padrão e deixa trocar o componente de imagem e de link. Se a
medição da AC2 mostrar custo de renderização, a memoização por bloco é escrita no projeto.

## Atribuição

| Origem | Licença | O que entra no Bizu | Atribuição |
|---|---|---|---|
| `ai`, `@ai-sdk/*`, `@openrouter/ai-sdk-provider` | Apache-2.0 | Dependências | A do `package.json`; nenhum arquivo copiado |
| `react-markdown`, `remark-gfm` | MIT | Dependências | idem |
| assistant-ui | MIT | Nada copiado; ideias de anatomia | Citação em `docs/context/tech/34-assistente-chat.md`; cabeçalho no arquivo se algum trecho for adaptado |
| CopilotKit | MIT | Nada copiado; ideias | Citação no mesmo arquivo |
| Mastra | Apache-2.0, menos `ee/` | Nada copiado | Citação; **proibido** usar `ee/` e `packages/connect` |
| NexWei, ZAP CRM BR | Projetos do mesmo proprietário | Decisões e lições | Citadas por decisão, aqui e em `spec.md` |
