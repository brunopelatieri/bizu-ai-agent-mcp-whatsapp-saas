---
description: Núcleo de ferramentas dos assistentes (MCP, chat e agentes)
paths:
  - "src/lib/tools/**"
  - "src/db/schema/tools.ts"
---

# Ferramentas: o que não quebrar

- Ação de saída ou de compromisso (enviar, convidar, cobrar, exclusão da LGPD, personificar) nunca vira ferramenta sem spec própria. Exclusão é pedido que a pessoa aprova na tela.
- `runAs` só em `dispatcher.ts`. Nenhum outro caminho cria principal.
- A ferramenta só fala por `ctx.call`, em rota que ela declarou: sem banco, `fetch`, `getEnv`, sessão nem `node:*` em `catalog/`.
- Quem autoriza é a rota da API. `permission` só decide se a ferramenta aparece: use a mesma que a rota exige, e nunca devolva o que a tela não mostra a essa pessoa.
- Organização nunca é argumento. Ela é a do principal.
- Resposta por lista branca de campos, montada à mão: nunca repasse o objeto da API. Sem e-mail, telefone ou credencial (exceção: o e-mail das contas, em `plataforma`).
- Texto escrito por terceiros sai só em `thirdParty()`; no resumo da confirmação, só por `quoted()`.
- Escrita que troca ou tira algo tem `confirmation: "token"`, com o `args` inteiro e, em `state`, tudo o que o resumo mostra. `additive` é só para o que acrescenta.
- No chat toda escrita espera o clique: só `confirmByClick` consome, e código nunca vale fora do `mcp`. Nos agentes falha fechada (AG3), e `requestApproval`, fora do `mcp` (AC5).
- Exclusão só pede (`ctx.requestApproval`). `decideApproval` e `asPerson` só em rota de clique, com a sessão da pessoa e sem principal; o `DELETE` nunca entra em `routes`.
- Na caixa de entrada, assistente só grava o que está em `INBOX_WRITABLE` (`routes.ts`). Enviar nunca entra.
- Falha vem de `response.failure`; não invente mensagem com corpo de erro, e não engula o erro.
- Nada de argumento ou resultado em `tool_call`, log ou auditoria. Só `call-store.ts` insere em `tool_call`, só `confirmation-store.ts` abre e consome `tool_confirmation`, e só `approval-store.ts`, `tool_approval`.
- O núcleo não importa `src/lib/{mcp,ai,ai-chat,agents,knowledge}/` nem lê variável deles.
- Lista negra (`routes.ts`) e listas de teste são escritas à mão. Rota nova que grava reprova `blocked-routes.test.ts` até alguém a classificar; tirar linha pede spec.
- Ferramenta nova entra em `EXPECTED` (`registry.test.ts`), com o snapshot e o peso conferidos.
- Categoria, conjunto ou desfecho novo muda `sets.ts` **e** o `CHECK`, por migration.

Detalhe e motivo: `docs/context/tech/37-ferramentas.md`.
