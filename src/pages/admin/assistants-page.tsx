import { useState } from "react";
import { type Page, useAdminQuery, useIsPlatformOwner } from "@/components/admin/admin-api";
import { Pager } from "@/components/admin/pager";
import { PageTitle, QueryState } from "@/components/admin/query-state";
import { stayInRange, useRevokeConnection } from "@/components/assistants/assistants-api";
import { ConnectionList } from "@/components/assistants/connection-list";
import { PlatformAssistants } from "@/components/assistants/platform-assistants";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import type { AdminAssistantsView } from "@/lib/schemas/assistants";
import { useAuth } from "@/providers/auth-provider";

type View = AdminAssistantsView & Page<AdminAssistantsView["items"][number]>;

function InstallationCard({ installation }: { installation: View["installation"] }) {
  const none = installation.allowedClients.length + installation.dcrOrigins.length === 0;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Instalação</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Isto vem do ambiente do servidor: muda só pela variável e um novo deploy.
        </p>
        {none ? (
          <p className="text-destructive">
            O módulo está ligado, mas nenhum aplicativo é aceito: ninguém consegue autorizar.
            Preencha <code>MCP_ALLOWED_CLIENTS</code> ou <code>MCP_DCR_ORIGINS</code>.
          </p>
        ) : null}
        {(
          [
            ["Aplicativos aceitos (documento)", installation.allowedClients],
            ["Origens de registro automático", installation.dcrOrigins],
          ] as const
        ).map(([label, items]) => (
          <div key={label}>
            <p className="font-medium">{label}</p>
            {items.length > 0 ? (
              <ul className="break-all text-muted-foreground">
                {items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : (
              <p className="text-muted-foreground">Nenhum.</p>
            )}
          </div>
        ))}
      </CardContent>
    </Card>
  );
}

function AssistantsPanel() {
  const [page, setPage] = useState(1);
  const [q, setQ] = useState("");
  const view = useAdminQuery<View>("/api/admin/assistants", { page, q: q.trim() });
  const owner = useIsPlatformOwner();
  const revoke = useRevokeConnection();
  const data = view.data;
  stayInRange(data, page, setPage);

  return (
    <>
      {data?.platform ? <PlatformAssistants view={data.platform} /> : null}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Conexões das organizações</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <Input
            aria-label="Buscar pela organização"
            placeholder="Buscar pela organização"
            className="max-w-xs"
            value={q}
            onChange={(event) => {
              setQ(event.target.value);
              setPage(1);
            }}
          />
          <QueryState {...view}>
            {data ? (
              <>
                <ConnectionList
                  items={data.items}
                  empty="Nenhuma conexão ativa."
                  pending={revoke.isPending}
                  onRevoke={
                    owner
                      ? ({ id }) => revoke.mutate(`/api/admin/assistants/connections/${id}`)
                      : undefined
                  }
                />
                <Pager page={page} total={data.total} pageSize={data.pageSize} onPage={setPage} />
              </>
            ) : null}
          </QueryState>
        </CardContent>
      </Card>

      {data ? (
        <>
          <InstallationCard installation={data.installation} />
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Aplicativos conhecidos</CardTitle>
            </CardHeader>
            <CardContent className="space-y-1 text-sm">
              {data.apps.length === 0 ? (
                <p className="text-muted-foreground">Nenhum aplicativo se apresentou ainda.</p>
              ) : (
                data.apps.map((app) => (
                  <p key={`${app.host}-${app.name}`} className="flex items-center gap-2">
                    {app.name}
                    <span className="text-muted-foreground">{app.host}</span>
                    {app.disabled ? <Badge variant="destructive">Bloqueado</Badge> : null}
                  </p>
                ))
              )}
            </CardContent>
          </Card>
        </>
      ) : null}
    </>
  );
}

export function AdminAssistantsPage() {
  const { mcpModule, accountLoading } = useAuth();

  return (
    <div className="max-w-3xl space-y-6">
      <PageTitle
        title="Assistentes"
        description="Conexões de assistentes de IA (MCP) em toda a plataforma."
      />
      {accountLoading ? null : mcpModule ? (
        <AssistantsPanel />
      ) : (
        <p className="text-sm text-muted-foreground">
          Os assistentes estão desligados nesta instalação (<code>MCP_ENABLED</code>).
        </p>
      )}
    </div>
  );
}
