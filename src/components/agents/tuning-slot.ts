import type { ComponentType } from "react";
import { useCan } from "@/components/auth/can";
import { useAuth } from "@/providers/auth-provider";

/**
 * O que o módulo `agent_tuning` (`src/components/agent-tuning/`) acrescenta às telas dos agentes.
 * Descoberto por `import.meta.glob`: sem a pasta, não há aba nem botão.
 */

export type AgentTuningSlot = {
  /** A aba "Exemplos" do editor. `disabled`: somente leitura ou suporte. */
  ExamplesPanel: ComponentType<{ agentId: string; disabled: boolean }>;
  /** "Virar exemplo" de uma execução. `fromRecord`: não foi um teste da própria pessoa. */
  PromoteRun: ComponentType<{
    runId: string;
    input: string;
    output: string;
    fromRecord?: boolean;
  }>;
};

const files = import.meta.glob<{ default: AgentTuningSlot }>("../agent-tuning/slot.ts", {
  eager: true,
});

const slot = () => Object.values(files)[0]?.default ?? null;

/** `null` sem o módulo, com ele desligado ou para quem não administra agentes. */
export function useAgentTuning() {
  const { agentTuningModule } = useAuth();
  const can = useCan();

  return agentTuningModule && can("agent", "manage") ? slot() : null;
}
