import { Navigate } from "react-router";
import { PageTitle } from "@/components/admin/query-state";
import { SettingsNav } from "@/components/app/settings-nav";
import { Approvals } from "@/components/assistants/approvals";
import { MyConnections } from "@/components/assistants/my-connections";
import { OrganizationAssistants } from "@/components/assistants/organization-assistants";
import { useCan } from "@/components/auth/can";
import { useAuth } from "@/providers/auth-provider";

/** Seções independentes, cada uma com a sua permissão: uma nova entra sem mexer nas outras. */
export function AssistantsSettingsPage() {
  const { mcpModule } = useAuth();
  const can = useCan();

  // Desligado na instalação, a tela não existe.
  if (!mcpModule) return <Navigate to="/app/configuracoes" replace />;

  const connect = can("assistant", "connect");
  const manage = can("assistant", "manage");

  return (
    <div className="max-w-2xl space-y-6">
      <PageTitle title="Configurações" />
      <SettingsNav />
      {connect ? <Approvals /> : null}
      {connect ? <MyConnections /> : null}
      {manage ? <OrganizationAssistants /> : null}
      {connect || manage ? null : (
        <p className="text-sm text-muted-foreground">
          Você não tem permissão para conectar assistentes nesta organização.
        </p>
      )}
    </div>
  );
}
