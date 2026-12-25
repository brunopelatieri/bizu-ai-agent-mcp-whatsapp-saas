import { PageTitle } from "@/components/admin/query-state";
import { AgentSettingsPanel } from "@/components/agents/agent-settings";
import { AgentsAccess } from "@/components/agents/agents-gate";
import { SettingsNav } from "@/components/app/settings-nav";

export function AgentsSettingsPage() {
  return (
    <div className="max-w-2xl space-y-6">
      <PageTitle title="Configurações" />
      <SettingsNav />
      <AgentsAccess>
        <AgentSettingsPanel />
      </AgentsAccess>
    </div>
  );
}
