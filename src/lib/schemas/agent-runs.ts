import { z } from "zod";
import { AGENT_RUN_LIMITS, type AgentAudience, agentReasoningLevels } from "@/lib/agents/limits";
import type { ToolCategory } from "@/lib/agents/tool-catalog";
import {
  type AgentRunMode,
  agentRunModes,
  type AgentRunStatus,
  agentRunStatuses,
  type AgentStepKind,
  type AgentStepStatus,
} from "@/lib/constants/agent-runs";

/** Contratos do playground e do registro de execuções (`src/api/agent-runs.ts`), da API e das telas. */

export const agentRunOverridesSchema = z.strictObject({
  model: z
    .string()
    .max(200)
    .regex(/^[a-z0-9_-]+:\S+$/, "Modelo inválido.")
    .optional(),
  params: z
    .strictObject({
      temperature: z.number().min(0).max(1).optional(),
      maxOutputTokens: z.number().int().min(1).max(200_000).optional(),
      reasoning: z.enum(agentReasoningLevels).optional(),
    })
    .optional(),
});
export type AgentRunOverrides = z.infer<typeof agentRunOverridesSchema>;

const runVersionSchema = z.union([
  z.enum(["draft", "active"]),
  z.strictObject({ id: z.uuid() }),
]);

export const playgroundPreviewSchema = z.strictObject({
  version: runVersionSchema,
  overrides: agentRunOverridesSchema.optional(),
});

export const playgroundRunSchema = playgroundPreviewSchema.extend({
  input: z.string().trim().min(1, "Escreva o pedido.").max(AGENT_RUN_LIMITS.input),
  /** A conversa de teste, que mora só no navegador. */
  history: z
    .array(
      z.strictObject({
        role: z.enum(["user", "assistant"]),
        text: z.string().min(1).max(AGENT_RUN_LIMITS.historyText),
      }),
    )
    .max(AGENT_RUN_LIMITS.historyMessages)
    .refine(
      (items) => items.reduce((total, { text }) => total + text.length, 0) <= AGENT_RUN_LIMITS.historyText,
      "A conversa de teste ficou grande demais. Comece outra.",
    )
    .default([]),
  /** Nesta fase só a simulação existe: `true` é recusado. */
  real: z.boolean().default(false),
});
export type PlaygroundRunInput = z.input<typeof playgroundRunSchema>;
export type PlaygroundPreviewInput = z.input<typeof playgroundPreviewSchema>;

export const agentRunsQuerySchema = z.strictObject({
  agentId: z.uuid().optional(),
  mode: z.enum(agentRunModes).optional(),
  status: z.enum(agentRunStatuses).optional(),
  mine: z.enum(["true", "false"]).optional(),
  cursor: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T[\d:.]{8,20}Z_[0-9a-f-]{36}$/)
    .optional(),
});
export type AgentRunsQuery = z.infer<typeof agentRunsQuerySchema>;

export const AGENT_RUN_MODE_LABELS: Record<AgentRunMode, string> = {
  playground: "Teste",
  chat: "Conversa",
  action: "Botão no produto",
  trigger: "Gatilho",
  eval: "Avaliação",
};

export const AGENT_RUN_STATUS_LABELS: Record<AgentRunStatus, string> = {
  queued: "Na fila",
  running: "Em andamento",
  waiting_decision: "Esperando decisão",
  succeeded: "Concluída",
  failed: "Falhou",
  cancelled: "Parada",
  timeout: "Tempo esgotado",
  budget: "Limite de custo",
  interrupted: "Interrompida",
  expired: "Decisão vencida",
  handed_off: "Passada a uma pessoa",
};

/** "O que vai ao modelo": sai do mesmo montador que a execução usa. */
export type AgentPromptPreview = {
  model: { ref: string; label: string; contextTokens: number; tools: boolean };
  /** `null`: o rascunho. */
  versionNumber: number | null;
  instructions: string;
  tools: Array<{
    name: string;
    title: string;
    description: string;
    set: string;
    category: ToolCategory;
  }>;
  /** Estimativa, sem o pedido da pessoa. */
  tokens: { instructions: number; tools: number };
  limits: { maxSteps: number; timeoutS: number; budgetMicroUsd: number };
};

/** O que um passo guarda para exibir: já mascarado e cortado. */
export type AgentStepContent = { text?: string; args?: string; result?: string };

export type AgentRunStepView = {
  seq: number;
  kind: AgentStepKind;
  toolName: string | null;
  /** `null`: a ferramenta já não existe; mostra-se o nome. */
  toolTitle: string | null;
  toolCategory: string | null;
  status: AgentStepStatus;
  errorCode: string | null;
  durationMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  costMicroUsd: number | null;
  /** `null`: apagado, ou quem lê não pode ver. */
  content: AgentStepContent | null;
};

export type AgentRunListItem = {
  id: string;
  agentId: string | null;
  agentName: string;
  mode: AgentRunMode;
  dryRun: boolean;
  status: AgentRunStatus;
  outcomeCode: string | null;
  /** `null`: a pessoa saiu. */
  userName: string | null;
  mine: boolean;
  /** `null` no rascunho, ou quando a versão saiu com o agente. */
  versionNumber: number | null;
  modelRef: string;
  steps: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number | null;
  createdAt: string;
  finishedAt: string | null;
};

export type AgentRunDetail = AgentRunListItem & {
  audience: AgentAudience;
  overrides: AgentRunOverrides | null;
  input: string | null;
  output: string | null;
  timeline: AgentRunStepView[];
  /** Quem lê vê o registro, mas o conteúdo é da pessoa da execução e do proprietário. */
  contentHidden: boolean;
  contentPrunedAt: string | null;
  canErase: boolean;
};

export type AgentRunPage = { runs: AgentRunListItem[]; nextCursor: string | null };

/** O fim de uma execução, no último evento do stream. */
export type AgentRunSummary = {
  runId: string;
  status: AgentRunStatus;
  outcomeCode: string | null;
  /** Frase para a pessoa; `null` quando deu certo. */
  message: string | null;
  steps: number;
  toolCalls: number;
  inputTokens: number;
  outputTokens: number;
  costMicroUsd: number | null;
  durationMs: number;
  firstTokenMs: number | null;
};

/**
 * O stream de uma execução: um JSON por linha (`application/x-ndjson`). Formato próprio porque só a pasta
 * do chat importa o AI SDK na tela. Raciocínio e dado do provedor não têm evento.
 */
export type AgentRunEvent =
  | { type: "start"; runId: string; modelLabel: string; fallback: boolean }
  | { type: "text"; delta: string }
  | { type: "tool"; name: string; title: string }
  | { type: "step"; step: AgentRunStepView }
  | { type: "end"; run: AgentRunSummary };
