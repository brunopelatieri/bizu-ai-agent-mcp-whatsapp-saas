import { Link } from "react-router";
import { PageTitle } from "@/components/admin/query-state";
import { RunsAccess } from "@/components/agents/runs-access";
import { RunsList } from "@/components/agents/runs-list";

export function AgentRunsPage() {
  return (
    <div className="max-w-4xl space-y-4">
      <Link to="/app/agentes" className="text-sm text-primary hover:underline">
        ← Agentes
      </Link>
      <PageTitle
        title="Execuções"
        description="O que os agentes rodaram. Cada pessoa vê as suas; quem administra os agentes vê todas."
      />
      <RunsAccess>
        <RunsList />
      </RunsAccess>
    </div>
  );
}
