import { closeStaleRuns } from "@/lib/agents/run-store";
import { closeStaleUsage } from "@/lib/ai/usage-store";
import { pruneAgentRuns } from "@/lib/lgpd/agent-data";

/**
 * `agent.sweep`: fecha a execução cujo processo morreu, com o uso dela pelo pior caso, e aplica os prazos do
 * registro. A poda também roda em `maintenance.prune`, que vale com o módulo desligado.
 */
export async function sweepAgentRuns() {
  const closed = await closeStaleRuns();
  const usage = await closeStaleUsage();
  const pruned = await pruneAgentRuns();

  return { closed, usage, ...pruned };
}
