import { Link } from "react-router";
import { formatMs, formatNumber, formatUsd } from "@/components/agents/run-format";
import { RunSteps } from "@/components/agents/run-steps";
import type { Turn } from "@/components/agents/run-stream";
import { useAgentTuning } from "@/components/agents/tuning-slot";
import { Markdown } from "@/components/ai/markdown";
import { Message } from "@/components/ai/message";
import type { AgentRunSummary } from "@/lib/schemas/agent-runs";

function Footer({ run }: { run: AgentRunSummary }) {
  return (
    <div className="space-y-1 text-xs text-muted-foreground">
      {run.message ? (
        <p role="alert" className="text-destructive">
          {run.message}
        </p>
      ) : null}
      <p>
        {run.steps} {run.steps === 1 ? "passo" : "passos"} ·{" "}
        {formatNumber(run.inputTokens + run.outputTokens)} tokens ({formatNumber(run.inputTokens)} de
        entrada, {formatNumber(run.outputTokens)} de saída) · {formatUsd(run.costMicroUsd)}
        {run.firstTokenMs === null ? "" : ` · primeiro pedaço em ${formatMs(run.firstTokenMs)}`}
      </p>
    </div>
  );
}

export function TestTurn({ turn }: { turn: Turn }) {
  const running = !turn.end && !turn.error;
  const tuning = useAgentTuning();

  return (
    <div className="min-w-0 space-y-2">
      {/* biome-ignore lint/a11y/useValidAriaRole: é a prop do componente, não o atributo ARIA. */}
      <Message role="user" author="Você">
        {turn.input}
      </Message>
      {/* biome-ignore lint/a11y/useValidAriaRole: é a prop do componente, não o atributo ARIA. */}
      <Message role="assistant" author="Agente">
        {turn.modelLabel ? (
          <p className="text-xs text-muted-foreground">
            {turn.modelLabel}
            {turn.fallback ? " (modelo reserva)" : ""}
          </p>
        ) : null}
        <RunSteps steps={turn.steps} />
        <div aria-live="polite" aria-busy={running}>
          {turn.answer ? <Markdown text={turn.answer} /> : null}
        </div>
        {running ? (
          <p role="status" className="text-muted-foreground">
            {turn.calling.length > 0
              ? `Usando: ${turn.calling.map((name) => turn.titles[name] ?? name).join(", ")}…`
              : "Respondendo…"}
          </p>
        ) : null}
        {turn.error ? (
          <p role="alert" className="text-destructive">
            {turn.error}
          </p>
        ) : null}
        {turn.end ? <Footer run={turn.end} /> : null}
        {turn.runId && !running ? (
          <div className="flex flex-wrap items-center gap-3">
            <Link
              to={`/app/agentes/execucoes/${turn.runId}`}
              className="text-xs text-primary hover:underline"
            >
              Ver esta execução
            </Link>
            {tuning && turn.answer ? (
              <tuning.PromoteRun runId={turn.runId} input={turn.input} output={turn.answer} />
            ) : null}
          </div>
        ) : null}
      </Message>
    </div>
  );
}
