---
description: "Agentes: cadastro, versões, teto da organização e alcance"
paths:
  - "src/lib/agents/**"
  - "src/api/agents.ts"
  - "src/lib/schemas/agent.ts"
  - "src/db/schema/agents.ts"
  - "src/components/agents/**"
---

# Agentes: o que não quebrar

- Um agente nunca pode mais do que quem o usa nem mais que o teto da organização. `reach.ts` só estreita.
- Só `agent-store.ts` escreve em `agent` e `agent_version`; só `settings-store.ts`, em `agent_tenant_setting`. Versão publicada é imutável.
- Toda rota: módulo desligado é 404; escrita passa por `agent:manage` e `blockWhileImpersonating`; teto é do proprietário, e ligar ou ampliar pede a senha.
- Métrica de plano ausente é **zero**. Vaga de agente confere e grava sob `withAgentSlot`.
- Falha fechada: o que não dá para conferir (ferramenta, modelo, sub-agente) recusa a publicação.
- `src/lib/lgpd/agent-data.ts` é do núcleo: não importa `src/lib/agents/` nem lê variável do módulo. O schema também não importa o módulo.
- Arquivo novo do módulo entra em `OTHER_MODULES.agents` (`scripts/check-module-removal.mjs`).
- Nada de `src/lib/agents/` chama modelo na AG1; quando chamar, é por `src/lib/ai/run.ts`.

Detalhe e motivo: `docs/context/tech/35-agentes.md`.
