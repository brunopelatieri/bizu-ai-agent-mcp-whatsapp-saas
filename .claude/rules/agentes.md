---
description: "Agentes: cadastro, versões, teto da organização, alcance e execução"
paths:
  - "src/lib/agents/**"
  - "src/api/agents.ts"
  - "src/api/agent-*.ts"
  - "src/jobs/agents.ts"
  - "src/lib/schemas/agent.ts"
  - "src/lib/schemas/agent-runs.ts"
  - "src/db/schema/agents.ts"
  - "src/components/agents/**"
  - "src/lib/agent-tuning/**"
  - "src/components/agent-tuning/**"
  - "src/lib/schemas/agent-tuning.ts"
---

# Agentes: o que não quebrar

- Um agente nunca pode mais do que quem o usa nem mais que o teto da organização. `reach.ts` só estreita.
- Só `agent-store.ts` escreve em `agent` e `agent_version`; só `settings-store.ts`, em `agent_tenant_setting`. Versão publicada é imutável.
- Toda rota: módulo desligado é 404; escrita passa por `agent:manage` e `blockWhileImpersonating`; teto é do proprietário, e ligar ou ampliar pede a senha.
- Métrica de plano ausente é **zero**. Vaga de agente confere e grava sob `withAgentSlot`.
- Falha fechada: o que não dá para conferir (ferramenta, modelo, sub-agente) recusa a publicação.
- `src/lib/lgpd/agent-data.ts` é do núcleo: não importa `src/lib/agents/` nem depende de `AGENTS_ENABLED` (só lê os dois prazos `AGENT_RUN_*_RETENTION_DAYS`). O schema também não importa o módulo.
- Arquivo novo do módulo entra em `OTHER_MODULES.agents` ou `.agent_tuning` (`scripts/check-module-removal.mjs`).
- Exemplos: só `example-store.ts` toca `agent_example`; só o aprovado vai ao modelo, e texto mudado volta a rascunho.
- Só `runner.ts` chama modelo, por `streamModel`, com plano de `composeRun`. Nenhum outro caminho monta execução.
- Dinheiro antes do modelo: teto do dia, do mês e vaga conferidos em `startRun`. Acesso relido (`recheck.ts`) antes de cada passo e ferramenta; perdeu ou não deu para conferir, para.
- Só `run-store.ts` escreve em `agent_run*`, e o texto passa por `run-content.ts`. Conteúdo só para a pessoa da execução e o proprietário; rota de execução recusa personificação **também no `GET`**.
- O teste só simula (`dryRun`) até a AG3, e `access.autonomous` fica vazio até a AG7. Dado que liga execução a cliente ou conversa entra em `purgeRunContentFor`.

Detalhe e motivo: `docs/context/tech/35-agentes.md`.
