import type { AgentStepKind, AgentStepStatus } from "@/lib/constants/agent-runs";

export const formatUsd = (microUsd: number | null) =>
  microUsd === null
    ? "sem custo registrado"
    : `US$ ${(microUsd / 1e6).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;

export const formatMs = (ms: number) =>
  ms < 1_000 ? `${ms} ms` : `${(ms / 1_000).toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s`;

export const formatNumber = (value: number) => value.toLocaleString("pt-BR");

export const formatDateTime = (iso: string) => new Date(iso).toLocaleString("pt-BR");

export const STEP_KIND_LABELS: Record<AgentStepKind, string> = {
  model: "Chamada ao modelo",
  tool: "Ferramenta",
  subagent: "Sub-agente",
  decision: "Decisão",
  delivery: "Envio",
};

export const STEP_STATUS_LABELS: Record<AgentStepStatus, string> = {
  ok: "ok",
  refused: "recusado",
  error: "erro",
  simulated: "simulado",
  pending: "pendente",
  unknown: "sem confirmação",
};
