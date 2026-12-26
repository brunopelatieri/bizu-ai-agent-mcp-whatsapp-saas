import type { AgentTuningModule } from "@/lib/agents/tuning";
import { getEnv } from "@/lib/env";
import { approvedExamples } from "./example-store";
import { buildExamplesBlock } from "./examples";

/** O que o módulo entrega à execução dos agentes (`src/lib/agents/tuning.ts`). */
export default {
  async examplesBlock(tenantId, agentId) {
    if (!getEnv().AGENT_TUNING_ENABLED) return null;

    return buildExamplesBlock(await approvedExamples(tenantId, agentId));
  },
} satisfies AgentTuningModule;
