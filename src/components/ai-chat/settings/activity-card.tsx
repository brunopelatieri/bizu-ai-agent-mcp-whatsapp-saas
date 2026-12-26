import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pager } from "@/components/admin/pager";
import { QueryState } from "@/components/admin/query-state";
import { aiKeys } from "@/components/ai-chat/queries";
import { settingsLabels as text } from "@/components/ai-chat/settings/labels";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { apiFetch } from "@/lib/api/client";
import {
  AI_ACTIVITY_PAGE,
  type AiActivityItem,
  type AiActivityPage,
  type AiActivityPeriod,
  aiActivityPeriods,
} from "@/lib/schemas/ai-chat";
import { useAuth } from "@/providers/auth-provider";

const VARIANTS = {
  ok: "secondary",
  refused: "outline",
  error: "destructive",
  simulated: "outline",
} as const satisfies Record<AiActivityItem["outcome"], string>;

/** O que o assistente consultou, por quem e quando. Nunca o conteúdo: a conversa é da pessoa. */
export function ActivityCard() {
  const tenantId = useAuth().tenant?.id ?? "";
  const [period, setPeriod] = useState<AiActivityPeriod>("30");
  const [page, setPage] = useState(1);
  const query = useQuery({
    queryKey: [...aiKeys.activity(tenantId), period, page],
    queryFn: () => apiFetch<AiActivityPage>(`/api/ai/activity?period=${period}&page=${page}`),
    placeholderData: keepPreviousData,
    retry: false,
  });
  const items = query.data?.items ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{text.activityTitle}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <p className="text-muted-foreground">{text.activityHint}</p>
        <select
          aria-label={text.period}
          value={period}
          onChange={(event) => {
            setPeriod(event.target.value as AiActivityPeriod);
            setPage(1);
          }}
          className="h-9 rounded-lg border border-input bg-background px-2"
        >
          {aiActivityPeriods.map((value) => (
            <option key={value} value={value}>
              {text.periods[value]}
            </option>
          ))}
        </select>

        <QueryState {...query}>
          {items.length === 0 ? (
            <p className="text-muted-foreground">{text.noActivity}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{text.when}</TableHead>
                  <TableHead>{text.person}</TableHead>
                  <TableHead>{text.tool}</TableHead>
                  <TableHead>{text.outcome}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item) => (
                  <TableRow key={item.id}>
                    <TableCell className="whitespace-nowrap">
                      {new Date(item.createdAt).toLocaleString("pt-BR")}
                    </TableCell>
                    <TableCell>{item.person ?? text.gone}</TableCell>
                    <TableCell>{item.title}</TableCell>
                    <TableCell>
                      <Badge variant={VARIANTS[item.outcome]}>{text.outcomes[item.outcome]}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          <Pager
            page={page}
            total={query.data?.total ?? 0}
            pageSize={query.data?.pageSize ?? AI_ACTIVITY_PAGE}
            onPage={setPage}
          />
        </QueryState>
      </CardContent>
    </Card>
  );
}
