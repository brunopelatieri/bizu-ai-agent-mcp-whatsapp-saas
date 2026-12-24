# SPEC, parte 9: referências estudadas, licenças e provedores

- **Índice:** `spec.md`. **Fases:** AG0 e KB0 (que repetem as conferências com o código e os
  pacotes na versão instalada).
- As pastas de referência são **somente leitura**. Nada foi alterado nelas.
- Como ler as marcas: **[lido]** foi lido no código ou na página por um subagente desta
  sessão; **[resumo]** veio de página web lida por resumo, não pelo texto cru; **[não
  conferido]** não foi verificado e vai para a fase de inventário. Quem escreveu esta SPEC não
  releu linha a linha o que os subagentes relataram.

## Decisão em uma frase

O Bizu **não adota** nenhum framework de agentes. Usa o AI SDK por dentro da camada de modelo
(item 2), o registro de ferramentas do item 1, e escreve o próprio cadastro, o próprio executor
e o próprio registro de execução. Das referências, ficam ideias e, em um caso, um algoritmo
pequeno portado com atribuição.

## O que cada referência ensinou

| Referência | O que tem | O que o Bizu aproveita | O que não aproveita |
|---|---|---|---|
| **AI SDK** (`E:\Documentos\0004_GitHub\ai`, Apache-2.0) | Laço de ferramentas, `ToolLoopAgent`, sub-agente como ferramenta, aprovação de ferramenta, `embed` e `embedMany`, `rerank`, telemetria por passo | Tudo por dentro de `src/lib/ai/`. O padrão "agente como ferramenta" para a delegação (A8). O uso por passo para o custo | `ToolLoopAgent` e `WorkflowAgent` direto no módulo (A11); a aprovação nativa (o Bizu tem a do núcleo); telemetria do SDK (desligada na camada de modelo do item 2); resumable streams (pedem Redis) |
| **Mastra, agentes** (`mastra`, Apache-2.0 fora de `ee/`) | Agentes guardados com registro fino e versões, sub-agente como ferramenta, memória, workflows | A forma "registro fino mais versões imutáveis, com campos alterados e nota" (A4), como ideia | A dependência (traz armazenamento próprio, sem `tenant_id` nem RLS, com DDL fora do Drizzle); memória; workflows (pedem pubsub próprio) |
| **Mastra, RAG e avaliação** (`packages/rag`, `packages/evals`) | Divisão recursiva de texto, ferramenta de busca vetorial, `PgVector`, avaliadores com checagens determinísticas, conjuntos e experimentos | O algoritmo de divisão recursiva, **portado** (ver "Licenças"); a lista de checagens, como ideia (A32); o aviso de que busca que engole erro esconde falha (o Bizu separa falha de vazio) | O pacote (traz `js-tiktoken` e uma tabela por índice, sem RLS); o índice ivfflat padrão |
| **assistant-ui** (MIT) | Mensagens aninhadas por `parentId`, cartão de aprovação, lista de fontes, cascata de passos, medidor de custo | Ideias de interface (`spec-interface.md`) | A dependência (decisão PC6 do chat: interface própria) |
| **CopilotKit** (MIT fora de `showcase/`) | Eventos de execução do protocolo AG-UI, execuções com `parent_run_id`, fechamento de passos abertos na falha | A lição "fechar todo passo aberto quando a execução falha" e a coluna de execução pai | O protocolo e o runtime |
| **NexWei** (projeto irmão) | Sem modelo de linguagem no produto; um plano de agentes em que o agente propõe pela mesma API, com origem marcada | A lição "código de confirmação não prova que há uma pessoa": por isso, sem pessoa, fila de decisão por clique (A15) | – |
| **ZAP CRM BR** (projeto irmão) | Agente em produção: base de conhecimento com busca híbrida, resposta automática no WhatsApp com travas, registro de chamadas gravado antes de executar, avaliação, exemplos aprovados; **recusou fine-tuning** | Um só montador de execução (A5); as travas da resposta automática (pessoa atribuída, teto por conversa, releitura antes de enviar, link fora da lista vira passagem, passagem para pessoa); simulação no teste e na avaliação (A13); exemplos em vez de treino (A31); falha de busca diferente de vazio | Um agente por conta (o Bizu tem vários); a busca híbrida na primeira versão (A30) |

## AI SDK: o que foi lido e pesa no desenho

Lido no repositório local, no commit que a nota do subagente registra. A AG0 repete com o
pacote instalado.

- `streamText` sem `stopWhen` para em um passo; o laço precisa do teto explícito. **[lido]**
- Sub-agente é uma ferramenta cujo `execute` chama outro modelo. **Não há** limite de
  profundidade, detecção de ciclo nem soma do uso do filho no pai: o Bizu faz os três (A9,
  A10). **[lido]**
- Ferramenta de sub-agente **não pode** usar a aprovação nativa do SDK. É um dos motivos de o
  filho só ler (A39). **[lido]**
- Os ganchos de início e de fim de passo engolem erro; o ponto para decidir antes de um passo
  é o `prepareStep`. **[lido]** Conferido na AG0, com o pacote instalado.
- Vetores no SDK: OpenAI (`text-embedding-3-small`, 1536; `-3-large`, 3072, redutível) e
  Google (`gemini-embedding-001`, 3072, com `outputDimensionality`). Anthropic e xAI lançam
  `NoSuchModelError`. **[lido]** O pacote do OpenRouter expõe `textEmbeddingModel`.
  **[resumo]**
- `embedMany`: paralelismo ilimitado por padrão; o Google não devolve a contagem de uso, e a
  soma vira `NaN`. **[lido]**
- `rerank` existe no SDK, mas nenhum dos provedores diretos do projeto tem modelo de
  reordenação. **[lido]** O OpenRouter tem um endpoint de reordenação. **[resumo]**
- Não há API de fine-tuning no SDK. **[lido]**
- Versões no npm em 2026-12-24: `ai` 7.1.20, `@openrouter/ai-sdk-provider` 3.1.0. **[resumo]**

## Provedores: vetores, treino, arquivos e lote

Conferido em 2026-12-24 na documentação oficial, **por resumo de página**. Onde a página não
permitiu confirmar, está dito.

| Provedor | Treino de modelo | Vetores | Arquivos no provedor | Lote |
|---|---|---|---|---|
| OpenAI | **Encerrado em 15/12/2026** (endpoints em 410); modelos treinados valem até o modelo base sair, com datas em janeiro de 2027 | `text-embedding-3-small` (1536), `-3-large` (3072), parâmetro `dimensions` nos dois | Sim | Sim, 50% mais barato, inclusive vetores |
| Google, Gemini API | Não tem desde maio de 2025 | `gemini-embedding-001` (texto, 2.048 tokens) e `gemini-embedding-2` (8.192 tokens), 3072 redutíveis | Sim, apagados em 48 horas | Sim |
| Google, Vertex AI | **Tem** (treino supervisionado de modelos Gemini) | Os mesmos, e modelos mais antigos | Por Cloud Storage | Sim |
| Anthropic | Não tem na API; a página cita o Amazon Bedrock, com suporte que as páginas da AWS descrevem de forma contraditória **[não conferido]** | Não tem; indica a Voyage AI | Sim | Sim |
| xAI | Não tem | Há um endpoint no OpenAPI, sem modelo nem preço documentados **[não conferido]** | Sim | Sim, 20% mais barato |
| OpenRouter | Não tem | **Tem** (`/api/v1/embeddings`, com modelos da OpenAI, do Google e outros) | Sim | Sim |

O que isso decide:

- **Treino:** nenhum dos cinco. A fatia 3 é exemplos, avaliação e exportação (PA7).
- **Vetores:** OpenRouter, OpenAI e Google (PA8). Um modelo que entrega 1536 dimensões existe
  nos três caminhos.
- **Arquivos no provedor e lote:** existem, e **não são usados** nesta spec. Arquivo fica no
  `StorageProvider` do Bizu; a ingestão manda texto. Lote de vetores baratearia a troca de
  modelo de uma base grande: fica anotado como melhoria da KB3, não como requisito.
- **Reordenação:** fora da primeira versão (A30).

**Não conferido, e vai para a AG0 ou a KB0:** suporte dos modelos de vetores ao português,
medido (KB0, item 7); dimensões por modelo no catálogo do OpenRouter; retenção de dados de cada
endpoint de vetores; se o endpoint de vetores da xAI é utilizável; preço de lote de vetores.

## pgvector

- Versão estável 1.0.0, com imagens Docker para Postgres 17 e 18 vistas em 2026-12-24.
  **[resumo]** Imagem para Postgres 16 na 1.0.0: conferida na KB0 (`1.0.0-pg16-trixie`, Debian,
  sem variante Alpine). O projeto compila o pgvector sobre `postgres:16-alpine` (PA15).
- `vector`: guarda até 16.000 dimensões, indexa até 2.000. `halfvec`: indexa até 4.000.
  **[resumo]**
- Com filtro e índice aproximado, o filtro é aplicado depois da escolha dos vizinhos; a busca
  iterativa (a partir da 0.8) contorna, com ajuste por consulta. **[lido]** no adaptador
  `PgVector` do Mastra. É o motivo da busca exata (A25).

## Licenças

| Origem | Licença | O que pode | Observação |
|---|---|---|---|
| AI SDK | Apache-2.0 | Usar como dependência (é o que o item 2 faz) | – |
| Mastra, fora de `ee/` | Apache-2.0 | Portar código com atribuição ("Copyright (c) 2025 Kepler Software, Inc.") e nota de alteração | O núcleo importa pastas `ee/` de forma estática: por isso **não** vira dependência |
| Mastra, pastas `ee/` (`packages/core/src/{auth,agent-builder,identity,vault}/ee`, `packages/editor/src/ee`, `packages/playground*/src/ee`, `packages/_internals/auth/src/ee`) e `packages/connect` | Licença própria, restritiva | **Nada.** Não copiar e não usar como molde | O editor visual e o construtor de agentes do Mastra estão aí: a tela do Bizu não parte deles |
| assistant-ui | MIT | Ideias e, se um trecho for copiado, atribuição | Nenhum trecho está previsto |
| CopilotKit, fora de `showcase/` | MIT | Ideias | – |
| CopilotKit, `showcase/` | Source Available, proíbe usar o material para informar produto semelhante | **Nada.** Não foi usada como fonte | – |
| NexWei e ZAP CRM BR | Do mesmo proprietário | Ideias e lições | Nenhum código copiado; o ZAP é derivado de um projeto de terceiros, com créditos próprios |

**Único porte previsto:** o algoritmo de divisão recursiva de texto de `packages/rag` do
Mastra, para `src/lib/knowledge/chunk.ts`, sem a dependência de contagem de tokens (o Bizu
conta caracteres). O arquivo leva o cabeçalho de origem e de licença, e a AG0 (item 12) confere
antes se o trecho embute código de terceiros. Se houver dúvida, o algoritmo é escrito do zero.

**Conferido na AG0: embute.** O arquivo do Mastra deriva do divisor do LangChain (MIT), sem crédito.
**Proposta (AG0), a decidir pelo proprietário:** escrever do zero, sem porte (P8).

## O que as referências não têm, e o Bizu precisa

Nenhuma das quatro bibliotecas resolve, e por isso é desenho próprio:

- Organização (`tenant_id`, RLS) em tudo.
- Agente que roda com a permissão de uma pessoa, e não com a do servidor.
- Limite de profundidade, de árvore e de ciclo na delegação.
- Decisão humana assíncrona, com prazo, para agente sem pessoa.
- Saída para terceiros que não é ferramenta.
- Simulação imposta no ponto de execução da ferramenta.
