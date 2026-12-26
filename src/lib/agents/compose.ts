import { type AgentTarget, loadRunnable, type RunnableAgent } from "@/lib/agents/agent-store";
import { agentError } from "@/lib/agents/errors";
import { buildAgentInstructions } from "@/lib/agents/instructions";
import type { AgentSurface } from "@/lib/agents/limits";
import { resolveAgentModel } from "@/lib/agents/model";
import { accessOf, toolsFor } from "@/lib/agents/principal";
import { type LiveAuthority, readAuthority, type RunAuthority } from "@/lib/agents/recheck";
import type { ToolCategory } from "@/lib/agents/tool-catalog";
import { examplesBlockFor } from "@/lib/agents/tuning";
import { modelRef } from "@/lib/ai/resolve";
import type { ResolvedModel } from "@/lib/ai/types";
import { byteLength, bytesPerToken, tokensFromBytes, usdToMicro } from "@/lib/ai/usage";
import type { AgentRunMode } from "@/lib/constants/agent-runs";
import { getEnv } from "@/lib/env";
import type { AgentDefinition } from "@/lib/schemas/agent";
import type { AgentPromptPreview, AgentRunOverrides } from "@/lib/schemas/agent-runs";
import type { DefinedTool } from "@/lib/tools/types";

/**
 * O **único** montador de uma execução, para todos os modos (A5). Só lê: não grava, não conta e não chama
 * modelo. O que ele devolve é tudo o que o laço usa, e é também o que a tela mostra em "o que vai ao
 * modelo".
 */

export type ComposeInput = {
  target: AgentTarget;
  mode: AgentRunMode;
  authority: RunAuthority;
  /** Só em `playground` e `eval`. */
  overrides?: AgentRunOverrides;
  /** Nível na árvore. A raiz é 0. */
  depth?: number;
};

export type RunPlan = {
  agent: RunnableAgent;
  mode: AgentRunMode;
  authority: RunAuthority;
  live: LiveAuthority;
  depth: number;
  resolved: ResolvedModel;
  params: AgentDefinition["params"];
  overrides: AgentRunOverrides | null;
  instructions: string;
  /** Retrato do bloco de exemplos que está nas instruções; `null` sem exemplos. */
  examplesHash: string | null;
  tools: DefinedTool[];
  limits: { maxSteps: number; timeoutS: number; budgetMicroUsd: bigint };
};

/** Teste e avaliação rodam a versão que a pessoa escolher; o uso, só a que declara o lugar. */
const TESTING: readonly AgentRunMode[] = ["playground", "eval"];

export async function composeRun({
  target,
  mode,
  authority,
  overrides,
  depth = 0,
}: ComposeInput): Promise<RunPlan> {
  const testing = TESTING.includes(mode);
  // O rascunho e a troca de modelo só existem no teste, e o teste é de quem administra.
  if (!testing && (target.version === "draft" || overrides)) {
    throw agentError("AGENT_SURFACE_NOT_ALLOWED");
  }

  const live = await readAuthority(authority);
  if (testing && !live.permissions.includes("agent:manage")) throw agentError("AGENT_ACCESS_LOST");

  const agent = await loadRunnable(authority.tenantId, target);
  const { definition } = agent;
  if (!testing && !definition.surfaces.includes(mode as AgentSurface)) {
    throw agentError("AGENT_SURFACE_NOT_ALLOWED");
  }

  const resolved = await resolveAgentModel(
    authority.tenantId,
    overrides?.model ?? definition.model,
  );
  // Modelo que não chama ferramentas só escreve, e as instruções dizem isso a ele.
  const tools = resolved.model.capabilities.includes("tools")
    ? toolsFor(accessOf(live, definition, { depth }))
    : [];
  // Os exemplos são de quem roda as instruções: o sub-agente recebe os dele, nunca os do pai.
  const examples = await examplesBlockFor(authority.tenantId, agent.id);
  const { limits } = definition;
  const env = getEnv();
  const ceiling = usdToMicro(env.AGENT_RUN_BUDGET_USD);
  const own = limits.budgetMicroUsd === null ? null : BigInt(limits.budgetMicroUsd);

  return {
    agent,
    mode,
    authority,
    live,
    depth,
    resolved,
    params: { ...definition.params, ...overrides?.params },
    overrides: overrides ?? null,
    instructions: buildAgentInstructions({
      definition,
      tenantName: live.tenantName,
      hasTools: tools.length > 0,
      examples: examples?.text,
    }),
    examplesHash: examples?.hash ?? null,
    tools,
    limits: {
      // A definição foi conferida ao salvar, mas o teto da instalação pode ter baixado depois.
      maxSteps: Math.min(limits.maxSteps, env.AGENT_MAX_STEPS),
      timeoutS: Math.min(limits.timeoutS ?? env.AGENT_RUN_TIMEOUT_S, env.AGENT_RUN_TIMEOUT_S),
      budgetMicroUsd: own !== null && own < ceiling ? own : ceiling,
    },
  };
}

/** "O que vai ao modelo": o mesmo plano da execução, com o peso estimado. */
export function previewOf({ agent, instructions, tools, resolved, limits }: RunPlan): AgentPromptPreview {
  const { model } = resolved;
  const tokens = (value: unknown) => tokensFromBytes(byteLength(value), bytesPerToken(model));

  return {
    model: {
      ref: modelRef(model),
      label: model.label,
      contextTokens: model.contextTokens,
      tools: model.capabilities.includes("tools"),
    },
    versionNumber: agent.versionNumber,
    instructions,
    tools: tools.map(({ name, title, description, set, category }) => ({
      name,
      title,
      description,
      set,
      // `agentTools` já deixou de fora o que é `configure`.
      category: category as ToolCategory,
    })),
    tokens: {
      instructions: tokens(instructions),
      tools: tools.length === 0 ? 0 : tokens(
        tools.map(({ name, description, jsonSchema }) => ({ name, description, jsonSchema })),
      ),
    },
    limits: {
      maxSteps: limits.maxSteps,
      timeoutS: limits.timeoutS,
      budgetMicroUsd: Number(limits.budgetMicroUsd),
    },
  };
}
