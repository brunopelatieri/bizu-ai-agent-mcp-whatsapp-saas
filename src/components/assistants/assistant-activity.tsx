import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { Pager } from "@/components/admin/pager";
import { QueryState } from "@/components/admin/query-state";
import { Can } from "@/components/auth/can";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { apiFetch } from "@/lib/api/client";
import type {
  ActivityPeriod,
  AssistantActivityItem,
  AssistantActivityPage,
} from "@/lib/schemas/assistants";
import { useAuth } from "@/providers/auth-provider";

/**
 * "Atividade dos assistentes", pronta para entrar em `/app/configuracoes/assistentes`. Só o owner vê
 * (`assistant:manage`); o servidor confere de novo.
 */

const PERIODS: { value: ActivityPeriod; label: string }[] = [
  { value: "7", label: "Últimos 7 dias" },
  { value: "30", label: "Últimos 30 dias" },
  { value: "90", label: "Últimos 90 dias" },
];

const CATEGORY_LABELS: Record<AssistantActivityItem["category"], string> = {
  read: "Consulta",
  write: "Edição",
  configure: "Configuração",
  delete: "Pedido de exclusão",
};

const OUTCOMES: Record<
  AssistantActivityItem["outcome"],
  { label: string; variant: "secondary" | "outline" | "destructive" }
> = {
  ok: { label: "Concluída", variant: "secondary" },
  refused: { label: "Recusada", variant: "outline" },
  error: { label: "Com erro", variant: "destructive" },
  simulated: { label: "Simulada", variant: "outline" },
};

export function AssistantActivityTable({ items }: { items: AssistantActivityItem[] }) {
  if (items.length === 0) {
    return <p className="text-sm text-muted-foreground">Nenhuma chamada neste período.</p>;
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Quando</TableHead>
          <TableHead>Ferramenta</TableHead>
          <TableHead>Tipo</TableHead>
          <TableHead>Resultado</TableHead>
          <TableHead>Assistente</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((item) => (
          <TableRow key={item.id}>
            <TableCell className="whitespace-nowrap">
              {new Date(item.createdAt).toLocaleString("pt-BR")}
            </TableCell>
            <TableCell>
              <span title={item.tool}>{item.title}</span>
            </TableCell>
            <TableCell>{CATEGORY_LABELS[item.category]}</TableCell>
            <TableCell>
              <Badge variant={OUTCOMES[item.outcome].variant}>{OUTCOMES[item.outcome].label}</Badge>
            </TableCell>
            <TableCell className="text-muted-foreground">
              {item.app ?? "Conexão removida"}
              {item.person ? ` · ${item.person}` : null}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function ActivityLog({ connectionId }: { connectionId?: string }) {
  const { tenant } = useAuth();
  const [period, setPeriod] = useState<ActivityPeriod>("30");
  const [page, setPage] = useState(1);
  const params = new URLSearchParams({ period, page: String(page) });
  if (connectionId) params.set("connection", connectionId);

  const query = useQuery({
    queryKey: ["assistants", tenant?.id, "activity", connectionId ?? "", period, page],
    queryFn: () => apiFetch<AssistantActivityPage>(`/api/assistants/activity?${params}`),
    placeholderData: keepPreviousData,
    retry: false,
  });

  return (
    <>
      <Select
        items={PERIODS}
        value={period}
        onValueChange={(next) => {
          if (!next) return;
          setPeriod(next);
          setPage(1);
        }}
      >
        <SelectTrigger aria-label="Período" className="w-52">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {PERIODS.map(({ value, label }) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <QueryState {...query}>
        <AssistantActivityTable items={query.data?.items ?? []} />
        <Pager
          page={page}
          total={query.data?.total ?? 0}
          pageSize={query.data?.pageSize ?? 25}
          onPage={setPage}
        />
      </QueryState>
    </>
  );
}

/** Sem `connectionId`, a organização inteira. Troque a `key` junto com ele, para voltar à página 1. */
export function AssistantActivity({ connectionId }: { connectionId?: string }) {
  return (
    <Can resource="assistant" action="manage">
      <Card>
        <CardHeader>
          <CardTitle>Atividade dos assistentes</CardTitle>
          <CardDescription>
            O que os assistentes conectados fizeram na organização. O que foi perguntado e respondido não
            fica guardado.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <ActivityLog connectionId={connectionId} />
        </CardContent>
      </Card>
    </Can>
  );
}
