import type { AgentTuningSlot } from "@/components/agents/tuning-slot";
import { ExamplesPanel } from "./examples-panel";
import { PromoteRun } from "./promote-run";

/** O que o módulo entrega às telas dos agentes (`src/components/agents/tuning-slot.ts`). */
export default { ExamplesPanel, PromoteRun } satisfies AgentTuningSlot;
