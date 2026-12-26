import type { RunPlan } from "@/lib/agents/compose";
import { fakeResolved } from "@/lib/ai/testing";
import type { AiProviderModule } from "@/lib/ai/types";
import type { AgentDefinition, AgentSettings } from "@/lib/schemas/agent";

/** Só para testes: definição, configuração e plano de uma execução, sem banco. */

export const testDefinition = (changes: Partial<AgentDefinition> = {}): AgentDefinition => ({
  instructions: "Responda com educação.",
  model: null,
  params: {},
  toolSets: [],
  tools: [],
  excludeTools: [],
  knowledgeBaseIds: [],
  subagents: [],
  limits: { maxSteps: 8, budgetMicroUsd: null, timeoutS: null },
  surfaces: ["chat"],
  audience: "internal",
  subject: null,
  input: null,
  reply: null,
  ...changes,
});

export const testSettings = (changes: Partial<AgentSettings> = {}): AgentSettings => ({
  enabled: true,
  toolSets: ["basico"],
  writeEnabled: false,
  deleteEnabled: false,
  personalDataEnabled: false,
  automationEnabled: false,
  autoReplyEnabled: false,
  monthlyBudgetMicroUsd: null,
  terms: null,
  ...changes,
});

export const testAuthority = {
  userId: "22222222-2222-4222-8222-222222222222",
  tenantId: "11111111-1111-4111-8111-111111111111",
  sessionId: "sessao-de-teste",
  permission: "agent:manage" as const,
};

export function testPlan(provider: AiProviderModule, changes: Partial<RunPlan> = {}): RunPlan {
  const definition = testDefinition();

  return {
    agent: {
      id: "44444444-4444-4444-8444-444444444444",
      name: "Agente de teste",
      definition,
      definitionHash: "0".repeat(64),
      versionId: null,
      versionNumber: null,
    },
    mode: "playground",
    authority: testAuthority,
    live: { role: "owner", tenantName: "Clínica Teste", permissions: [], setting: testSettings() },
    depth: 0,
    resolved: fakeResolved(provider),
    params: {},
    overrides: null,
    instructions: "INSTRUCOES",
    examplesHash: null,
    tools: [],
    limits: { maxSteps: 4, timeoutS: 30, budgetMicroUsd: 1_000_000n },
    ...changes,
  };
}
