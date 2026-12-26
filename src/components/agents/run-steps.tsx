import { ChevronRight } from "lucide-react";
import { formatMs, formatUsd, STEP_KIND_LABELS, STEP_STATUS_LABELS } from "@/components/agents/run-format";
import { Badge } from "@/components/ui/badge";
import type { AgentRunStepView } from "@/lib/schemas/agent-runs";

/** Tudo aqui é texto puro: foi escrito pelo modelo ou veio de uma ferramenta. */
function Raw({ label, value }: { label: string; value: string | undefined }) {
  if (!value) return null;

  return (
    <div className="space-y-1">
      <p className="text-muted-foreground">{label}</p>
      <pre className="max-h-64 overflow-auto rounded-md bg-muted p-2 break-words whitespace-pre-wrap">
        {value}
      </pre>
    </div>
  );
}

function Step({ step, title }: { step: AgentRunStepView; title: string | undefined }) {
  const { content } = step;
  const name = step.toolName ? (title ?? step.toolName) : STEP_KIND_LABELS[step.kind];
  const figures = [
    step.durationMs === null ? null : formatMs(step.durationMs),
    step.costMicroUsd === null ? null : formatUsd(step.costMicroUsd),
  ].filter(Boolean);
  const filled = Boolean(content && (content.text || content.args || content.result));
  const head = (
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
      <span className="min-w-0 break-words">
        {step.seq}. {name}
      </span>
      {step.status === "ok" ? null : (
        <Badge variant={step.status === "error" || step.status === "refused" ? "destructive" : "secondary"}>
          {STEP_STATUS_LABELS[step.status]}
        </Badge>
      )}
      {figures.length > 0 ? (
        <span className="text-xs text-muted-foreground">{figures.join(" · ")}</span>
      ) : null}
    </span>
  );

  return (
    <li className="rounded-lg border border-border px-3">
      {filled ? (
        <details className="group">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 py-1 md:min-h-9 [&::-webkit-details-marker]:hidden">
            {head}
            <ChevronRight aria-hidden className="size-4 shrink-0 group-open:rotate-90" />
          </summary>
          <div className="space-y-2 pb-3 text-xs">
            <Raw label="Texto" value={content?.text} />
            <Raw label="Argumentos" value={content?.args} />
            <Raw label="Resultado" value={content?.result} />
          </div>
        </details>
      ) : (
        <p className="flex min-h-11 items-center py-1 md:min-h-9">{head}</p>
      )}
    </li>
  );
}

export function RunSteps({
  steps,
  titles = {},
}: {
  steps: AgentRunStepView[];
  titles?: Record<string, string>;
}) {
  if (steps.length === 0) return null;

  return (
    <ol className="space-y-1">
      {steps.map((step) => (
        <Step key={step.seq} step={step} title={titles[step.toolName ?? ""]} />
      ))}
    </ol>
  );
}
