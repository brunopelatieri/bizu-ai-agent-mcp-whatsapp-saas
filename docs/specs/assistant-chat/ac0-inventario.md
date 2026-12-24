# AC0: inventário e prova

- **Parte de:** `spec-plano.md` ("O que a AC0 precisa provar").
- **Feito em:** 2026-12-24. **Nenhum código de produto.**
- **Protótipo:** branch local `proto/ac0` (commit `7f98fdd`), que não é mesclado nem enviado.
  Os nomes de arquivo `proto/…` e `src/api/ac0.ts` abaixo estão nele. Caminhos `ai/…`, `@ai-sdk/…`
  e `@openrouter/…` são de `node_modules`, nas versões da próxima seção.
- **Nenhum provedor real respondeu a um turno:** não há chave de provedor no ambiente local. O que
  foi à rede levou chave **falsa** e o texto "ola" ou "Diga olá". O resto usou respostas de
  mentira ou respostas gravadas que o repositório do AI SDK usa nos próprios testes.

## Resumo

- O desenho se sustenta: streaming, parada, `useChat`, `id` do servidor e continuação funcionam
  no servidor real do Bizu, sem plano B estrutural.
- **Seis pontos da spec não valem como escritos:** o parcial e o uso no aborto (4), o plano B do
  raciocínio (10), a conta do custo com cache (11), o PDF na xAI (14), o 401 como único sinal de
  chave recusada (16) e o uso depois de erro (17).
- **Três achados de segurança e privacidade fora da lista:** texto de raciocínio que escapa por
  metadados, endereço de provedor lido do ambiente, e OpenAI e xAI guardando a resposta por padrão.
- **Falta um turno real por provedor.** O script está pronto; ver "Comandos para o Bruno".

## Versões exatas

Instaladas juntas com `npm install --save-exact`, sem conflito de pares, em Node 24.22.2, npm
11.19.1, `zod` 4.6.7 e React 19.3.1.

| Pacote | Versão | | Pacote | Versão |
|---|---|---|---|---|
| `ai` | 7.1.20 | | `@ai-sdk/xai` | 5.0.70 |
| `@ai-sdk/react` | 4.0.216 | | `@openrouter/ai-sdk-provider` | 3.1.0 |
| `@ai-sdk/anthropic` | 4.0.128 | | `react-markdown` | 10.1.0 |
| `@ai-sdk/openai` | 4.0.144 | | `remark-gfm` | 4.0.1 |
| `@ai-sdk/google` | 4.0.149 | | | |

**Por que estas:** são as últimas publicadas em 2026-12-24, as mesmas que a spec leu, e a árvore
fica com **uma** cópia de `@ai-sdk/provider` (4.0.43) e de `@ai-sdk/provider-utils` (5.0.99). Não foi
preciso `@ai-sdk/openai-compatible`.

## Veredictos

Quando a pergunta tem uma metade que depende do provedor real, o veredicto diz as duas.

| # | Assunto | Veredicto | Evidência |
|---|---|---|---|
| 1 | Versões juntas | **Provado** | Seção anterior. Build de produção e `tsc` do app passam |
| 2 | Streaming no Hono e no Caddy | **Provado** | Servidor real (`src/server.ts`, build de produção, com `securityHeaders` e `csrfGuard`): `text/event-stream`, `no-store`, `x-accel-buffering: no`, 23 pedaços entre 184 ms e 2.398 ms. Caddy 2.11.9 com a compressão atual (`zstd`): 22 pedaços, 234 a 2.435 ms. Com a rota excluída: 19 pedaços, sem compressão. `proto/direto.txt`, `proto/caddy-18081.txt`, `proto/caddy-18082.txt` |
| 3 | Navegador fechado | **Provado**, com o caminho certo escrito na spec | `c.req.raw.signal` aborta na desconexão e nada lança para fora. Sem consumo no servidor o turno se perde. Com `result.consumeStream()` o modelo termina, mas o `onEnd` de `toUIMessageStream` dispara cedo, com texto parcial. Com `consumeSseStream` em `createUIMessageStreamResponse` o turno vai até o fim e há **um** `onEnd`, completo |
| 4 | Parar | **Não vale, e a spec muda assim:** o aborto encerra o pedido ao provedor na hora, mas `onAbort` só traz `callId`, `steps` concluídos e `reason`. O parcial vem de `toUIMessageStream.onEnd` (`isAborted: true`); o uso do passo interrompido é estimado | `ai/src/generate-text/stream-text.ts:2030-2060`; `proto/b.txt` ("4/17b"); provedor de mentira registrou `CORTADO_PELO_CLIENTE` |
| 5 | `useChat` só com a última mensagem | **Provado** | Corpos enviados: `{threadId, kind:"message", message:{text}}` e `{threadId, kind:"continue"}`. A opção é `prepareSendMessagesRequest`; a continuação é `sendMessage(undefined, { body: { kind: "continue" } })`. `proto/a.txt` |
| 6 | `id` do servidor e reabrir | **Provado** | `generateMessageId` chega no pedaço `start`; "ids iguais: true", "reabre igual: true"; as partes passam em `validateUIMessages`. `proto/a.txt` |
| 7 | OpenRouter | **Provado no pacote**; **não deu para provar no serviço**, e o risco é a recusa ou a rota diferente do previsto com `deny` | Corpo enviado: `provider: {data_collection:"deny", require_parameters:true, zdr:true}` (`proto/c.txt`). Custo em `providerMetadata.openrouter.usage.cost`, por passo. 402 e 429 chegam como `AI_APICallError`, com `isRetryable` falso e verdadeiro. Detalhe em "OpenRouter" |
| 8 | Schema portátil sem modo estrito | **Não deu para provar** (sem chave), e o risco é um modelo recusar o schema ou mandar argumento fora dele | Os cinco pacotes mandam o schema **sem alterar** (opcional ausente, `enum`, array de objetos, `maxItems`). A OpenAI recebe `strict: false`; nos outros o campo não vai. `proto/c.txt` |
| 9 | Pendente, parada e continuação | **Provado no SDK**; **não deu para provar nos cinco**, e o risco é o do item 10 | O laço para depois de 1 chamada; o pedido da continuação leva a chamada e o desfecho trocado, nos cinco formatos. `proto/a.txt`, `proto/c.txt` |
| 10 | Raciocínio e continuação | **O plano B não vale:** raciocínio não desliga em `claude-opus-5-6`, `claude-sonnet-5-6` e na família Fable, nem nos Gemini 4. A spec muda para "Raciocínio na continuação", abaixo. A aceitação sem o bloco **não deu para provar** | Documentação dos provedores e corpo do pedido (`proto/c.txt`, `proto/f.txt`) |
| 11 | Cache e uso | **Marcação provada; a conta não vale, e a spec muda assim:** `inputTokens` do SDK **já inclui** o cache, então a fórmula cobra duas vezes; e xAI e Google nunca informam escrita | Anthropic: `cache_control` nas instruções e na ferramenta. OpenRouter: só nas instruções (a marca na ferramenta é descartada). `@ai-sdk/xai` e `@ai-sdk/google` devolvem `cacheWrite: undefined` (`convert-google-usage.ts:41-43`) |
| 12 | Peso e SSR | **Provado** | 220,9 kB, **64,0 kB em gzip** (56,1 em brotli) além do que o `/app` já baixa (346,5 kB). Importado direto ou por `lazy`, o SSR responde 200 e renderiza a tabela do markdown. `proto/peso.mjs`, `proto/ssr-*.html` |
| 13 | Tempo ao primeiro pedaço | **Não deu para provar** (sem chave), e o risco é a métrica de 3 segundos do PRD não valer com raciocínio ligado | Só a rede foi medida: recusa de chave falsa em 91 a 648 ms, daqui, em OpenRouter, Anthropic, OpenAI e xAI. Isso não mede o modelo |
| 14 | Imagem e PDF | **Não vale para PDF na xAI:** o pacote recusa PDF em bytes antes de enviar. Nos outros quatro o corpo sai certo; a aceitação **não deu para provar** | `AI_UnsupportedFunctionalityError`, "xAI Responses requires a URL or a Files API reference". `proto/c.txt`. Tetos e custo em "Anexos" |
| 15 | Modelos de exemplo | **Provado** (lista levantada; QC2 respondida pelo proprietário) | Seção "Modelos para a QC2" |
| 16 | 401, 403 e `validateKey` | **Não vale, e a spec muda assim:** xAI e Google devolvem **400**, e não 401, para chave falsa. `validateKey` recusa chave falsa nos cinco. Chave válida e 403 com chave válida **não deram para provar** | Seção "Chave recusada" |
| 17 | Console e uso no erro | **A primeira metade está provada; a segunda não vale:** depois de abortar ou de quebrar no meio o uso não é informado, e a spec adota a estimativa | Padrão do SDK: 3 chamadas e 1 `console.error`. Com `maxRetries: 0` e `onError`: 1 chamada e console vazio. `result.usage` rejeita com `AbortError`. `proto/b.txt` |

## Detalhes que a implementação precisa

### Erro antes do primeiro pedaço

Um 402, 429 ou 503 do provedor chega **dentro** de uma resposta 200 já aberta. Para devolver os
códigos HTTP da spec e aplicar a nova tentativa e o reserva (C8), `run.ts` lê o primeiro pedaço
antes de montar a resposta. Provado: `503 > 503 > reserva responde`, 3 chamadas.

Quebra no meio do stream termina com `outcome.status = "completed"` e `finishReason = "error"`: o
`status = error` da mensagem precisa olhar os dois campos.

### OpenRouter

- As opções entram por `providerOptions.openrouter` ou na criação do modelo: `provider`, `user`,
  `reasoning`, `plugins`.
- Sem marcação, `data_collection` vale `allow`. `zdr: true` é mais forte, mas ainda admite rota de
  "Safety Retention", salvo se a conta exigir só ZDR. O próprio OpenRouter diz não guardar texto
  por padrão; os metadados ficam.
- **Nunca registrar** `error.message`, `responseBody` nem `requestBodyValues`: a mensagem traz o
  corpo bruto do fornecedor, o corpo traz `user_id`, e o último traz a conversa inteira.
- 403 também é orçamento da chave (`limit_source`) ou moderação. 503 também é "nenhum fornecedor
  atende às exigências": repetir não resolve, mas não faz mal.
- O pacote 3.1.0 calcula `noCacheTokens = total - leitura`, sem descontar a escrita. No OpenRouter,
  usar o custo informado.
- PDF em modelo sem leitura nativa vai por padrão ao `mistral-ocr`, outro fornecedor, a US$ 2 por
  mil páginas. Fixar o motor `native`.

### Raciocínio na continuação

A C28 (não guardar raciocínio) deixa a continuação sem o bloco que o modelo produziu antes do
clique. O que cada um diz:

| Provedor | O que a documentação ou o pacote diz sobre voltar sem o bloco |
|---|---|
| Anthropic | Pede o bloco ao devolver o resultado de ferramenta do turno em curso; na mesma tabela, aceita mensagem do assistente sem bloco. Contraditório: só o teste decide |
| OpenAI | Pede o bloco para o modelo continuar o raciocínio; não descreve erro na falta |
| xAI | Não conferido na documentação |
| Google | O pacote injeta uma assinatura de dispensa documentada e avisa no console |
| OpenRouter | Recomenda devolver; não descreve erro |

Dois fatos que valem em qualquer caminho:

- Dentro de um turno sem clique, o SDK devolve os blocos sozinho. Nada muda.
- Histórico antigo **sem nenhum** bloco é aceito pela Anthropic. A C28, como está, protege o Bizu
  da checagem de prefixo dos modelos novos: neles, um bloco só vale se instruções, ferramentas e
  mensagens anteriores forem idênticas, e o Bizu muda a data, a janela e os resultados antigos.

**Proposta ao proprietário**, nesta ordem:

1. **A (recomendada):** continuar sem o bloco. A C28 fica intacta. Depende de os cinco aceitarem,
   o que o script do Bruno responde na linha "continuação SEM bloco".
2. **B, só para o provedor que recusar:** guardar o bloco opaco em coluna própria de `ai_message`,
   fora de `parts`, só até a continuação, o cancelamento ou o prazo do cartão. Exige instruções e
   ferramentas idênticas na continuação. No OpenRouter o bloco pode trazer texto legível, e isso
   muda a C28.
3. **C:** o plano B do item 9, a mensagem "confirmei" gerada pelo servidor.

### Raciocínio que escapa por metadados

`sendReasoning: false` **não basta**. Com ferramenta no turno, o pacote do OpenRouter copia
`reasoning_details` para `callProviderMetadata` e `resultProviderMetadata` da parte da ferramenta.
No teste, o texto do raciocínio chegou ao navegador e às partes que seriam gravadas
(`proto/g.txt`). **Proposta:** tirar `providerMetadata`, `callProviderMetadata` e
`resultProviderMetadata` de cada pedaço enviado e de cada parte gravada, com teste. Sem os
metadados as partes ainda convertem para o modelo.

### Endereço e guarda no provedor

- `@ai-sdk/anthropic` lê `ANTHROPIC_BASE_URL` e `@ai-sdk/openai` lê `OPENAI_BASE_URL` do ambiente
  (`dist/index.js:8600` e `:14864`). Uma variável esquecida mandaria a chave a outro servidor e
  furaria a C7. **Proposta:** `createModel` passa `baseURL` explícito nos cinco.
- `@ai-sdk/openai` e `@ai-sdk/xai` pedem para o provedor **guardar** a resposta por padrão
  (`store ?? true`: `openai-responses-language-model.ts:662`, `xai-responses-language-model.ts:260`).
  **Proposta:** `store: false` nos dois. Conferido no corpo do pedido.
- Gemini na camada gratuita usa os dados para melhorar produtos; na paga, não. O guia precisa
  avisar. `claude-opus-5-6` e `claude-fable-5-2` exigem retenção de 30 dias na Anthropic.

### Custo com cache

**Proposta:** `noCacheTokens × preço_entrada + leitura × preço_leitura + escrita × preço_escrita +
saída × preço_saída`. Quando a escrita não vem, ela já está em `noCacheTokens` e sai pelo preço de
entrada. Limites:

- Preço dobra ou mais por faixa de tamanho: `claude-haiku-5-5` acima de 100 mil tokens e
  `grok-4.7` a partir de 200 mil. A janela de 48.000 tokens mantém o chat abaixo, mas instruções,
  ferramentas e anexos somam por fora.
- O Google anuncia escrita de cache cobrada nos Gemini 4 a partir de 12/01/2027, e o pacote não a
  informa: o custo estimado ficaria abaixo do real.

### Chave recusada

Pedidos reais, com chave falsa, em 2026-12-24:

| Provedor | Endereço de `validateKey` | Chave falsa | No turno, pelo SDK |
|---|---|---|---|
| OpenRouter | `GET /api/v1/key` | 401 | 401 |
| Anthropic | `GET /v1/models` | 401 `authentication_error` | 401 `authentication_error` |
| OpenAI | `GET /v1/models` | 401 `invalid_api_key` | 401 `invalid_api_key` |
| xAI | `GET /v1/api-key` | **400** `invalid-argument` | **400** `invalid-argument` |
| Google | `GET /v1beta/models?pageSize=1` | **400** `API_KEY_INVALID` | **400** `API_KEY_INVALID` |

- `GET /api/v1/models` do OpenRouter responde 200 com chave falsa. **Não serve**, como a spec temia.
- **Proposta:** cada módulo diz qual erro de turno é **suspeita** de chave recusada (401; mais 400
  com `API_KEY_INVALID` no Google; mais qualquer 400 na xAI, cujo código não distingue chave de
  pedido ruim). A suspeita só dispara `validateKey`. Como esse endereço não leva parâmetro da
  pessoa, 400 ou 401 nele é chave recusada; 403, 429, 5xx e falha de rede são `unavailable`.
- A OpenAI devolve parte da chave na mensagem de erro: mais um motivo para não registrar o texto.

### Anexos

| Provedor | Imagem em bytes | PDF em bytes | Teto (documentação) | Custo de entrada |
|---|---|---|---|---|
| Anthropic | Sai certo | Sai certo | Imagem de 10 MB em base64; PDF de 600 páginas (100 em contexto menor que 1M); pedido de 128 MB | Imagem até 4.784 tokens; PDF de 1.500 a 3.000 de texto mais até 1.568 de imagem, **por página** |
| OpenAI | Sai certo | Sai certo | 50 MB por arquivo e por pedido | Imagem de 1024×1024: cerca de 1.229 no `gpt-6-astra`; PDF soma texto e imagem de cada página |
| Google | Sai certo | Sai certo | PDF de 50 MB e 1.000 páginas | 280, 560 (padrão) ou 1.120 por página |
| xAI | Sai certo | **Recusado pelo pacote** | Imagem de 25 MiB | Não conferido |
| OpenRouter | Sai certo | Sai certo | Do fornecedor | Do fornecedor, ou OCR à parte |

**Proposta:** estimar 5.000 tokens por imagem e 4.600 **por página** de PDF. "Um custo fixo por
arquivo" não serve para PDF: 100 páginas passam de 400 mil tokens. O Bizu precisa contar as páginas
e ter um teto próprio, que é decisão do proprietário na AC9. `pdf` não entra em
`capabilities` de modelo com `provider = xai`: subir o arquivo ao provedor está fora do escopo e
liga uma busca executada por ele, contra a C9.

### Vetores (para a KB0 e a KB1)

`embed` e `embedMany` existem com `maxRetries`, `maxParallelCalls` e `providerOptions`. O padrão de
`maxParallelCalls` é **sem limite**. Lote máximo por chamada: OpenAI 2.048, Google 100, OpenRouter
sem teto no pacote. Anthropic e xAI lançam `NoSuchModelError`, como a spec previu.

## Modelos para a QC2

**Decisão do proprietário (2026-12-24): o padrão é o mais barato da lista.** No Bizu, é
`openai/gpt-6-luna` pelo OpenRouter; em cada provedor direto, o da coluna "Padrão". O modelo mais
forte fica no catálogo como opção.

Lista conferida em **2026-12-24** na página oficial de cada provedor. Preço em US$ por milhão de
tokens, entrada / saída.

| Provedor | Padrão (o mais barato) | Opção mais forte | Fonte |
|---|---|---|---|
| **OpenRouter** (padrão do Bizu) | `openai/gpt-6-luna`, 0,10 / 0,50 | `anthropic/claude-sonnet-5.6`, 2 / 10 | [API de modelos](https://openrouter.ai/api/v1/models) |
| Anthropic | `claude-haiku-5-5`, 0,10 / 0,50 | `claude-sonnet-5-6`, 2 / 10 | [Modelos](https://platform.claude.com/docs/en/models/overview) |
| OpenAI | `gpt-6-luna`, 0,10 / 0,50 | `gpt-6.2-sol`, 2 / 10 | [Modelos](https://developers.openai.com/api/docs/models) |
| xAI | `grok-4.3`, 1,25 / 2,50 | `grok-4.7`, 2 / 6 | [Modelos](https://docs.grok.com/docs/models) |
| Google | `gemini-3.5-flash-lite`, 0,30 / 2,50 | `gemini-helium`, 1,50 / 7,50 | [Modelos](https://aistudio.google.com/docs/models), [preços](https://aistudio.google.com/docs/pricing) |

- Todos aceitam ferramentas e imagem. O OpenRouter também oferece os equivalentes dos outros
  quatro: `anthropic/claude-haiku-5.5`, `openai/gpt-6.2-sol`, `x-ai/grok-4.7`, `x-ai/grok-4.3`,
  `google/gemini-helium` e `google/gemini-3.5-flash-lite`, ao mesmo preço de tabela.
- **O id muda de forma:** ponto no OpenRouter (`claude-sonnet-5.6`), hífen na Anthropic direta
  (`claude-sonnet-5-6`).
- **Evitar no seed:** `gemini-3.8-flash` (o preço dobra em 01/01/2027), as versões 3.6 e 3.7 do
  Flash no OpenRouter (saem em 28/01/2027) e `gemini-4-argon` (descontinuado).
- **`AI_SEED_MODEL`:** o exemplo é `openrouter:openai/gpt-6-luna`. No OpenRouter,
  `anthropic/claude-haiku-5.5` custa o mesmo até 100 mil tokens de entrada e é a troca natural.
- **Ainda sem prova:** nenhum dos dois rodou com ferramentas. O turno real já usa os modelos da
  coluna "Padrão"; se o `gpt-6-luna` errar as ferramentas, a escolha volta ao proprietário.

## Comandos para o Bruno

O script faz, por provedor: teste da chave, texto, ferramenta com o schema portátil, cartão
pendente, continuação sem e com o bloco de raciocínio, imagem e PDF. Só manda texto de mentira, não
imprime chave nem corpo de erro, e pula quem não tem chave. **Cobra na sua conta**: são cerca de
dez pedidos curtos por provedor. Ele já rodou até o fim com o provedor de mentira.

1. Ponha as chaves que tiver em `E:\Documentos\0004_GitHub\bizu-ai-agent-mcp-whatsapp-saas\.env.local`:
   `AI_OPENROUTER_API_KEY`, `AI_ANTHROPIC_API_KEY`, `AI_OPENAI_API_KEY`, `AI_XAI_API_KEY`,
   `AI_GOOGLE_API_KEY`. As linhas já estão no arquivo, vazias.
2. Abra o protótipo em uma pasta à parte e instale (já feito nesta máquina em 2026-12-24; pule para
   o passo 3):

```powershell
git -C E:\Documentos\0004_GitHub\bizu-ai-agent-mcp-whatsapp-saas worktree add E:\Documentos\0004_GitHub\bizu-proto-ac0 proto/ac0
```

```powershell
Set-Location E:\Documentos\0004_GitHub\bizu-proto-ac0; npm ci
```

3. Rode um provedor por vez (troque o último nome por `anthropic`, `openai`, `xai` ou `google`):

```powershell
npx tsx --env-file=E:\Documentos\0004_GitHub\bizu-ai-agent-mcp-whatsapp-saas\.env.local proto/turno-real.ts openrouter
```

4. Repita com os modelos em que o bloco de raciocínio importa mais:

```powershell
$env:AC0_MODELO_ANTHROPIC = "claude-sonnet-5-6"; npx tsx --env-file=E:\Documentos\0004_GitHub\bizu-ai-agent-mcp-whatsapp-saas\.env.local proto/turno-real.ts anthropic
```

```powershell
$env:AC0_MODELO_OPENROUTER = "anthropic/claude-sonnet-5.6"; npx tsx --env-file=E:\Documentos\0004_GitHub\bizu-ai-agent-mcp-whatsapp-saas\.env.local proto/turno-real.ts openrouter
```

| Linha da saída | Fecha |
|---|---|
| `teste da chave` com 200 | 16 (chave válida) |
| `texto`: `primeiro=` | 13 (sem o peso das ferramentas; medir de novo na AC2 e na AC3) |
| `ferramenta`: `argumentos` com `quantidade` ausente na caneta | 8 |
| `continuação SEM bloco` e `COM bloco` | 9 e 10. Se a primeira falhar e a segunda passar, vale a proposta B |
| `lido` e `escrito` | 11. Os textos são curtos demais para gerar cache: zero é o esperado, e a leitura real fica para a AC1 |
| `custo=` no OpenRouter | 7 |
| `imagem` e `pdf` | 14. Na xAI o `pdf` falha por desenho |

## O que mudou na spec, e por quê

Correção de fato (nome de API, comportamento conferido) foi aplicada. Mudança de desenho está no
texto como **"Proposta (AC0)"** e só vale com o aceite do proprietário.

| Arquivo | Mudança | Tipo |
|---|---|---|
| `spec-modelo.md` | Como passar as opções do OpenRouter e onde vem o custo | Fato |
| `spec-modelo.md` | `baseURL` explícito nos cinco; `store: false` na OpenAI e na xAI | Proposta |
| `spec-modelo.md` | Suspeita de chave recusada por módulo; 400 da xAI e do Google; endereços de `validateKey` | Proposta |
| `spec-modelo.md` | Primeiro pedaço lido antes de responder | Proposta |
| `spec-modelo.md` | Fórmula do custo com `noCacheTokens`; estimativa do passo interrompido | Proposta |
| `spec-modelo.md` | Raciocínio na continuação: sai "roda com o raciocínio desligado"; entram A, B e C | Proposta |
| `spec-conversa.md` | `prepareSendMessagesRequest`, caminho do `continue`, `consumeSseStream` | Fato |
| `spec-conversa.md` | Continuação regrava a **mesma** mensagem do assistente (com `id` novo a tela duplica o cartão) | Proposta |
| `spec-conversa.md` | Parcial e uso na parada; `status = error` também por `finishReason` | Proposta |
| `spec-conversa.md` | Metadados do provedor fora do stream e das partes | Proposta |
| `spec-conversa.md` | Estimativa de anexo por página; teto de páginas; sem PDF na xAI | Proposta |
| `spec-interface.md` | Caminho do `continue` | Fato |
| `spec-seguranca.md` | O que `data_collection: "deny"` cobre; `store: false`; camada gratuita do Google | Fato e proposta |
| `spec-referencias.md`, `spec-plano.md`, `spec.md` | Ponteiros para este arquivo | Fato |

## O que o AG0 herda

Só apontamentos para `docs/specs/agentes/spec-plano.md` ("O que a AG0 precisa provar"). Feitos com
modelo de mentira; a AG0 continua por fazer.

| Item da AG0 | O que a AC0 já viu |
|---|---|
| 1 (sub-agente no `execute`) | O `execute` recebe `abortSignal`. Falta testar `generateModel` dentro dele e o uso separado |
| 2 (delegações em série) | Ferramentas do mesmo passo rodam **em paralelo** por padrão. `streamText` tem `toolCallConcurrency`; com `1`, rodam em série (`proto/g.txt`). Falta conferir em `generateText` |
| 3 (abortar no gancho) | Exceção em `onStepEnd` é engolida e o laço segue (3 chamadas). Em `prepareStep` para e chega ao `onError`. Em `stopWhen` para **sem** `onError`. Abortar pelo sinal em `prepareStep` chama `onAbort`, mas uma chamada ao modelo ainda sai, já com o sinal abortado |
| 4 (estado serializado com raciocínio) | A saída "continua com o raciocínio desligado" **não vale** nos modelos citados no item 10. O bloco opaco volta ao provedor nos cinco se for guardado (`proto/f.txt`); nos Claude novos só vale com instruções, ferramentas e mensagens anteriores idênticas |
| 5 (pendente para o laço) | `generateText` também para: 1 chamada, `finishReason: "tool-calls"` |
| 11 (custo por execução) | Vale a mesma correção da fórmula de custo |

As versões que a AG0 deve usar são as deste arquivo.

## O que não foi conferido

- Nenhum turno com chave válida, em nenhum dos cinco (itens 7 a 11, 13, 14 e 16, na metade que
  depende do provedor).
- 403 com chave válida, 402 e 429 reais: só documentação e resposta de mentira.
- Se `data_collection: "deny"` com `require_parameters` ainda acha fornecedor para os modelos
  sugeridos.
- Documentação da xAI sobre raciocínio na continuação, tamanho de arquivo e custo de imagem.
- Retenção exigida pelo `claude-sonnet-5-6`; e a política de retenção da OpenAI, da xAI e do Google
  além do que está acima.
- Tempo do primeiro pedaço com as instruções e a lista de ferramentas do tamanho previsto.
- Documentação do AI SDK em `ai-sdk.dev`: o comportamento foi lido no código instalado e executado.
- Caddy com TLS e HTTP/2 (o teste foi em HTTP, local) e a VPS de produção.

## Fontes

Abertas em 2026-12-24, além das páginas da QC2:

- **Anthropic:** [blocos de raciocínio](https://platform.claude.com/docs/en/build-with-claude/thinking/reference/blocks),
  [checagem de prefixo](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks),
  [mudar ferramentas ou instruções](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/change-tools-or-instructions),
  [erros](https://platform.claude.com/docs/en/api/errors),
  [PDF](https://platform.claude.com/docs/en/build-with-claude/pdf-support),
  [imagem](https://platform.claude.com/docs/en/build-with-claude/vision).
- **OpenAI:** [raciocínio](https://developers.openai.com/api/docs/guides/reasoning),
  [PDF](https://developers.openai.com/api/docs/guides/pdf-files),
  [imagem](https://developers.openai.com/api/docs/guides/images-vision).
- **xAI:** [arquivos no chat](https://docs.grok.com/developers/model-capabilities/files/chat-with-files).
- **Google:** [raciocínio](https://aistudio.google.com/docs/thinking),
  [documentos](https://aistudio.google.com/docs/document-processing).
- **OpenRouter:** [escolha de fornecedor](https://openrouter.ai/docs/guides/routing/provider-selection),
  [dados guardados](https://openrouter.ai/docs/guides/privacy/data-collection),
  [erros](https://openrouter.ai/docs/api/reference/errors-and-debugging),
  [raciocínio](https://openrouter.ai/docs/guides/best-practices/reasoning-tokens),
  [cache](https://openrouter.ai/docs/guides/best-practices/prompt-caching),
  [PDF](https://openrouter.ai/docs/guides/overview/multimodal/pdfs).

## Textos para a sessão principal aplicar

Não aplicados aqui, para não colidir com as sessões paralelas.

**`docs/context/status.md`**, no item "Assistente de chat nativo", trocar o trecho que vai de "e a
fase **AC0**" até "na versão instalada)." por:

> A fase **AC0** foi feita em 2026-12-24 (`docs/specs/assistant-chat/ac0-inventario.md`): streaming,
> parada, `useChat` e continuação provados no servidor do Bizu, com versões exatas escolhidas. QC2
> respondida: o padrão é o modelo mais barato (`openai/gpt-6-luna` pelo OpenRouter). Nenhum provedor real foi testado, por falta de chave: o script e os
> comandos estão no inventário. **Aguardam o proprietário:** as mudanças marcadas "Proposta (AC0)"
> na spec e o turno real por provedor, que decide o raciocínio na continuação.

No mesmo item, trocar "QC1 a QC4" por "QC1, QC3 e QC4" e tirar "modelos de exemplo" da lista de
perguntas pendentes.

**`docs/context/INDEX.md`**, na linha do assistente de chat, acrescentar: "resultado da AC0,
versões exatas e modelos de exemplo: `docs/specs/assistant-chat/ac0-inventario.md`".
