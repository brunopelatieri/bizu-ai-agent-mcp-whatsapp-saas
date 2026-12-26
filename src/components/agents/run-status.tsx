import { Badge } from "@/components/ui/badge";
import type { AgentRunStatus } from "@/lib/constants/agent-runs";
import { AGENT_RUN_STATUS_LABELS } from "@/lib/schemas/agent-runs";

const FAILED: AgentRunStatus[] = ["failed", "timeout", "budget", "interrupted"];

export function RunStatusBadge({ status }: { status: AgentRunStatus }) {
  const variant = FAILED.includes(status)
    ? "destructive"
    : status === "succeeded"
      ? "default"
      : "secondary";

  return <Badge variant={variant}>{AGENT_RUN_STATUS_LABELS[status]}</Badge>;
}
