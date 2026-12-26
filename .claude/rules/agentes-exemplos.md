---
description: "Exemplos dos agentes: quem escreve, o que vai ao modelo e virar exemplo"
paths:
  - "src/lib/agent-tuning/**"
  - "src/components/agent-tuning/**"
  - "src/lib/schemas/agent-tuning.ts"
---

# Exemplos dos agentes: o que não quebrar

- Só `example-store.ts` lê e escreve `agent_example` (a LGPD é direta), e toda escrita trava a linha do agente.
- Só o aprovado vai ao modelo; texto mudado volta a rascunho, e aprovar leva o `contentHash` lido.
- Toda rota pede `agent:manage` e recusa sessão personificada **também no `GET`**; módulo desligado é 404.
- "Virar exemplo" nunca vale para conversa; do teste, só quem rodou; do resto, quem lê o conteúdo.

Detalhe e motivo: `docs/context/tech/35-agentes.md`.
