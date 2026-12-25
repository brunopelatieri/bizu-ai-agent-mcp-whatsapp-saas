---
description: Telas da caixa de entrada (atendimento, composer, transferência e emoji)
paths:
  - "src/components/inbox/**"
  - "src/pages/inbox-page.tsx"
  - "src/lib/emoji/**"
---

# Telas da caixa de entrada: o que não quebrar

- Client-only, só pela API com TanStack Query (`inbox-api.ts`, chaves em `["inbox", tenantId, …]`). O cliente só esconde botões; quem decide é o servidor.
- Texto de mensagem sempre como texto; links só `http(s)`, com `rel="noopener noreferrer"`.
- Conteúdo de mensagem nunca em `console.*` nem em log.
- O tempo real (`use-inbox-events.ts`) só **invalida** queries pelos ids; nunca escreve o evento no cache.
- Filtro de número: só o id do canal mora na URL (`?canal=<id>`, `channel-filter.ts`), nunca busca, nome nem telefone; id inválido ou de outro escopo cai em "todos". Links e `navigate` usam `useInboxPath()`.
- Os componentes leem o escopo só de `inbox-scope.tsx` (`useInboxScope`, `useInboxCan`): nunca `/api/inbox` nem `/app/atendimento` à mão, porque as mesmas peças servem à plataforma.
- O painel "Também neste contato" some sem outra conversa.
- "Continuar por outro número": o botão decide o estado por `transferEntry` e não mostra aviso de número não oficial (D-5). A lista da tela não é confiável: a rota revalida.
- Estrela: a tela só lê `MessageView.isFavorite` e relê após o `PUT`; nunca escreve no cache.
- Emoji: o seletor só escolhe o caractere, nunca fala com a API; dados só de `/emojibase` (`npm run emoji:sync`), **nunca** de CDN, com `emojibaseUrl` explícito (a CSP segue com `connect-src 'self'`); `localStorage` só sob `bizu:emoji:*`, por usuário, via `src/lib/emoji/storage.ts`; a inserção passa por `insertAtCursor` e pelo `change` do composer, e o botão segue o bloqueio do campo.

Detalhe e motivo: `docs/context/tech/30-caixa-de-entrada.md`.
