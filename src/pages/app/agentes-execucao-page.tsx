import { Link, useParams } from "react-router";
import { RunDetail } from "@/components/agents/run-detail";
import { RunsAccess } from "@/components/agents/runs-access";

export function AgentRunPage() {
  const { runId = "" } = useParams();

  return (
    <div className="max-w-3xl space-y-4">
      <Link to="/app/agentes/execucoes" className="text-sm text-primary hover:underline">
        ← Execuções
      </Link>
      <RunsAccess>
        <RunDetail key={runId} runId={runId} />
      </RunsAccess>
    </div>
  );
}
