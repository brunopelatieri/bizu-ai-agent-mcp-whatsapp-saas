import { useAdminQuery } from "@/components/admin/admin-api";
import { QueryState } from "@/components/admin/query-state";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { AdminAiProvider } from "@/lib/schemas/ai";

export const useAiProviders = () =>
  useAdminQuery<{ providers: AdminAiProvider[] }>("/api/admin/ai/providers");

export function ProvidersTab() {
  const query = useAiProviders();
  const providers = query.data?.providers ?? [];

  return (
    <QueryState {...query}>
      <Card>
        <CardHeader>
          <CardTitle>Provedores deste servidor</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <p className="text-muted-foreground">
            A chave é uma variável de ambiente e nunca aparece nem é digitada aqui. Os provedores ativos
            saem de <code>AI_PROVIDERS</code>.
          </p>
          {providers.length === 0 ? (
            <p>Nenhum provedor ativo. O assistente não responde até haver um.</p>
          ) : (
            <ul className="divide-y rounded-md border">
              {providers.map((provider) => (
                <li
                  key={provider.id}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                >
                  <span>
                    <span className="font-medium">{provider.label}</span>{" "}
                    <code className="text-xs text-muted-foreground">{provider.envKey}</code>
                  </span>
                  <Badge variant={provider.hasKey ? "default" : "outline"}>
                    {provider.hasKey ? "Chave configurada" : "Chave ausente"}
                  </Badge>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </QueryState>
  );
}
