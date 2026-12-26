import { sweepAgentRuns } from "@/lib/agents/sweep";
import { getEnv } from "@/lib/env";

/** `agent.sweep` (cron): execução órfã e prazos do registro. Com o módulo desligado, a poda é a diária. */
export async function handleAgentSweep() {
  if (!getEnv().AGENTS_ENABLED) return;
  await sweepAgentRuns();
}
