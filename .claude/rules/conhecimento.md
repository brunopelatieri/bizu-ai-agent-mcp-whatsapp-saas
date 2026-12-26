---
description: Base de conhecimento (bases, documentos, ingestão e vetores)
paths:
  - "src/lib/knowledge/**"
  - "src/lib/privacy/**"
  - "src/api/knowledge.ts"
  - "src/jobs/knowledge.ts"
  - "src/components/knowledge/**"
  - "src/pages/knowledge-*"
---

# Base de conhecimento: o que não quebrar

- Conteúdo de documento e título nunca vão para log, auditoria, mensagem de erro nem payload de job; erro que sai do job é novo, sem `cause`.
- PDF só se lê no worker de `extract.ts`, um por vez, com prazo e vigia de RSS. Formato novo entra em `KNOWLEDGE_MIMES` com teste de arquivo hostil.
- A ingestão não segura transação durante extração nem vetores; trechos, contadores e `ready` gravam juntos, com a base travada.
- Todo teto se confere no servidor sob a trava da organização. Limite do plano ausente ou `null` é **zero**.
- A busca é `search.ts`: quem chama diz o que pode ler (lista vazia é nenhuma base) e a audiência. Falha de modelo ou de banco é erro, nunca lista vazia.
- Vetor só sai de `embedModel`, que recusa zero, não finito e tamanho diferente de 1536.
- Na troca de modelo (`reindex.ts`) e na preparação, quem grava vetor trava a base e confere o modelo **de agora**: a virada ou o cancelamento podem ter acontecido desde o pedido ao provedor.
- Base que passa a responder a clientes pede `confirmIdentity`. Documento com dado pessoal sem confirmação fica fora da busca externa.
- O original é `file` `knowledge_document`: só as rotas de `/api/knowledge/*` o leem e apagam.
- O núcleo não importa `src/lib/knowledge/`: a linha que liga o módulo leva `// módulo:knowledge`, e a LGPD fica em `src/lib/lgpd/knowledge-data.ts`. Confira com `npm run check:module-removal -- knowledge`.

Detalhe e motivo: `docs/context/tech/36-conhecimento.md`.
