import { useQuery } from "@tanstack/react-query";
import { QueryState } from "@/components/admin/query-state";
import { aiKeys } from "@/components/ai-chat/queries";
import { portalSettingsLabels, settingsLabels as text } from "@/components/ai-chat/settings/labels";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiFetch } from "@/lib/api/client";
import type { AiTenantUsage } from "@/lib/schemas/ai-chat";
import { useAuth } from "@/providers/auth-provider";

/** Contagem, nunca conteúdo: as conversas são de cada pessoa. */
export function UsageCard() {
  const tenantId = useAuth().tenant?.id ?? "";
  const query = useQuery({
    queryKey: aiKeys.usage(tenantId),
    queryFn: () => apiFetch<AiTenantUsage>("/api/ai/usage"),
    retry: false,
  });
  const usage = query.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{text.usageTitle}</CardTitle>
      </CardHeader>
      <CardContent>
        <QueryState {...query}>
          {usage ? (
            <div className="space-y-3">
              <p className="font-medium">{text.usageTotal(usage.used, usage.limit)}</p>
              <p className="text-muted-foreground">{text.usageHint}</p>
              {usage.portal ? (
                <p>{portalSettingsLabels.usage(usage.portal.used, usage.portal.cap)}</p>
              ) : null}
              {usage.byPerson.length === 0 ? (
                <p className="text-muted-foreground">{text.noUsage}</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{text.person}</TableHead>
                      <TableHead className="text-right">{text.messages}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {usage.byPerson.map((person) => (
                      <TableRow key={person.userId ?? "gone"}>
                        <TableCell>{person.name ?? text.gone}</TableCell>
                        <TableCell className="text-right">{person.messages}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </div>
          ) : null}
        </QueryState>
      </CardContent>
    </Card>
  );
}
