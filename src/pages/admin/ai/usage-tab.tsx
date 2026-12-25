import { useState } from "react";
import { useAdminQuery } from "@/components/admin/admin-api";
import { QueryState } from "@/components/admin/query-state";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { AI_USAGE_DAYS, type AdminAiUsage } from "@/lib/schemas/ai";
import { formatCount, formatUsd, formatUtcDay } from "@/pages/admin/ai/format";

const periodItems = AI_USAGE_DAYS.map((days) => ({
  value: String(days),
  label: `Últimos ${days} dias`,
}));

export function UsageTab() {
  const [days, setDays] = useState("7");
  const query = useAdminQuery<AdminAiUsage>("/api/admin/ai/usage", { days });

  return (
    <div className="space-y-6">
      <Select items={periodItems} value={days} onValueChange={(value) => value && setDays(value)}>
        <SelectTrigger className="w-48" aria-label="Período">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {periodItems.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>

      <QueryState {...query}>{query.data ? <Report usage={query.data} /> : null}</QueryState>
    </div>
  );
}

function Report({ usage }: { usage: AdminAiUsage }) {
  const { spentUsd, budgetUsd, tenantShareUsd } = usage.today;
  const percent = budgetUsd > 0 ? Math.min(100, (spentUsd / budgetUsd) * 100) : 100;

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Hoje, com as chaves da plataforma</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3 text-sm">
          <p>
            <span className="text-2xl font-semibold">{formatUsd(spentUsd)}</span>{" "}
            <span className="text-muted-foreground">de {formatUsd(budgetUsd)}</span>
          </p>
          <div
            role="progressbar"
            aria-label="Gasto de hoje contra o teto do dia"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(percent)}
            className="h-2 overflow-hidden rounded-full bg-muted"
          >
            <div
              className={percent >= 100 ? "h-full bg-destructive" : "h-full bg-primary"}
              style={{ width: `${percent}%` }}
            />
          </div>
          <p className="text-muted-foreground">
            {percent >= 100
              ? "Teto atingido: o assistente volta quando o dia virar em UTC. "
              : "O dia vira em UTC. "}
            Uma organização sozinha usa até {formatUsd(tenantShareUsd)} por dia.
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Por organização e dia</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          {usage.truncated ? (
            <p className="text-sm text-muted-foreground">
              Só as {formatCount(usage.byTenantDay.length)} linhas mais recentes aparecem: faltam os dias mais
              antigos do período. Escolha um período menor. O quadro por modelo soma o período inteiro.
            </p>
          ) : null}
          <UsageTable
            heads={["Dia", "Organização"]}
            rows={usage.byTenantDay.map((row) => ({
              key: `${row.day}:${row.tenantId}`,
              cells: [
                formatUtcDay(row.day),
                row.tenantId ? (row.tenantName ?? "Organização excluída") : "Administração",
              ],
              ...row,
            }))}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Modelos mais usados</CardTitle>
        </CardHeader>
        <CardContent>
          <UsageTable
            heads={["Modelo", "Tokens (entrada / saída)"]}
            rows={usage.byModel.map((row) => ({
              key: `${row.provider}:${row.modelId}`,
              cells: [
                `${row.modelId} (${row.provider})`,
                `${formatCount(row.inputTokens)} / ${formatCount(row.outputTokens)}`,
              ],
              ...row,
            }))}
          />
        </CardContent>
      </Card>
    </div>
  );
}

type Row = {
  key: string;
  cells: [string, string];
  turns: number;
  failures: number;
  platformUsd: number;
  tenantUsd: number;
};

function UsageTable({ heads, rows }: { heads: [string, string]; rows: Row[] }) {
  if (rows.length === 0) {
    return <p className="text-sm text-muted-foreground">Nenhum uso no período.</p>;
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          {heads.map((head) => (
            <TableHead key={head}>{head}</TableHead>
          ))}
          <TableHead className="text-right">Turnos</TableHead>
          <TableHead className="text-right">Falhas</TableHead>
          <TableHead className="text-right">Custo da plataforma</TableHead>
          <TableHead className="text-right">Com chave própria (estimado)</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((row) => (
          <TableRow key={row.key}>
            <TableCell>{row.cells[0]}</TableCell>
            <TableCell>{row.cells[1]}</TableCell>
            <TableCell className="text-right tabular-nums">{formatCount(row.turns)}</TableCell>
            <TableCell className="text-right tabular-nums">{formatCount(row.failures)}</TableCell>
            <TableCell className="text-right tabular-nums">{formatUsd(row.platformUsd)}</TableCell>
            <TableCell className="text-right tabular-nums">{formatUsd(row.tenantUsd)}</TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
