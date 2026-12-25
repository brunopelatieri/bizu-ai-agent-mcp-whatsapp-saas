import { Copy } from "lucide-react";
import { toast } from "sonner";
import { QueryState } from "@/components/admin/query-state";
import { useMyAssistants, useRevokeConnection } from "@/components/assistants/assistants-api";
import { ConnectionList } from "@/components/assistants/connection-list";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { MyAssistants } from "@/lib/schemas/assistants";

/** O projeto derivado troca pelo endereço do guia dele. */
const GUIDE_URL =
  "https://github.com/brunopelatieri/bizu-ai-agent-mcp-whatsapp-saas/blob/main/docs/guides/mcp-conexao.md";

const OFF_REASON: Record<Exclude<MyAssistants["status"], "on">, string> = {
  off: "Os assistentes estão desligados nesta organização: nenhuma conexão funciona.",
  plan: "O plano da organização não inclui assistentes: nenhuma conexão funciona.",
};

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Copiado.");
  } catch {
    toast.error("Não foi possível copiar. Selecione o texto.");
  }
}

/** O endereço que a pessoa cola no aplicativo, com o guia. O mesmo para organização e plataforma. */
export function ConnectorAddress({ address }: { address: string }) {
  return (
    <>
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 truncate rounded-md bg-muted px-3 py-2 text-xs">
          {address}
        </code>
        <Button variant="outline" size="sm" onClick={() => void copy(address)}>
          <Copy className="size-3.5" aria-hidden="true" />
          Copiar
        </Button>
      </div>
      <a
        href={GUIDE_URL}
        target="_blank"
        rel="noreferrer noopener"
        className="text-primary hover:underline"
      >
        Guia de conexão passo a passo
      </a>
    </>
  );
}

export function MyConnections() {
  const view = useMyAssistants();
  const revoke = useRevokeConnection();
  const data = view.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Minhas conexões</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <QueryState {...view}>
          {data ? (
            <>
              {data.status === "on" ? (
                <div className="space-y-2 text-sm">
                  <p className="text-muted-foreground">
                    No aplicativo (Claude, ChatGPT, Grok), adicione um conector MCP com este
                    endereço e entre com a sua conta do Bizu.
                  </p>
                  <ConnectorAddress address={data.address} />
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">{OFF_REASON[data.status]}</p>
              )}
              <ConnectionList
                items={data.items}
                empty="Nenhum assistente conectado à sua conta nesta organização."
                pending={revoke.isPending}
                onRevoke={({ id }) => revoke.mutate(`/api/me/assistants/connections/${id}`)}
              />
            </>
          ) : null}
        </QueryState>
      </CardContent>
    </Card>
  );
}
