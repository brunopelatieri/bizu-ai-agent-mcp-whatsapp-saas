/**
 * O que o módulo `agent_tuning` (`src/lib/agent-tuning/`) acrescenta a uma execução: o bloco de exemplos
 * aprovados. Descoberto por `import.meta.glob`, como os outros módulos opcionais: sem a pasta, ou com ele
 * desligado, o agente roda sem exemplos. Falha ao ler os exemplos **sobe**: a execução não começa
 * diferente do que foi aprovado.
 */

export type ExamplesBlock = {
  /** O texto que vai nas instruções. */
  text: string;
  /** Retrato do que entrou, para `agent_run.examples_hash`. */
  hash: string;
};

export type AgentTuningModule = {
  /** `null`: módulo desligado ou nenhum exemplo aprovado. */
  examplesBlock(tenantId: string, agentId: string): Promise<ExamplesBlock | null>;
};

type ModuleFile = { default: AgentTuningModule };

function discover(): AgentTuningModule | null {
  try {
    const files = import.meta.glob<ModuleFile>("../agent-tuning/index.ts", { eager: true });
    return Object.values(files)[0]?.default ?? null;
  } catch {
    // `tsx` (seed, scripts) não tem `import.meta.glob` nem roda agente.
    return null;
  }
}

const tuning = discover();

export async function examplesBlockFor(tenantId: string, agentId: string) {
  return tuning ? tuning.examplesBlock(tenantId, agentId) : null;
}
