import { useInfiniteQuery } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import { Field } from "@/components/admin/field";
import { QueryState } from "@/components/admin/query-state";
import { SELECT_CLASS } from "@/components/agents/agent-fields";
import { useAgentList, useAgentsKey } from "@/components/agents/agents-api";
import { AgentsBlocked, isAgentsBlock } from "@/components/agents/agents-gate";
import { formatDateTime, formatUsd } from "@/components/agents/run-format";
import { RunStatusBadge } from "@/components/agents/run-status";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { apiFetch } from "@/lib/api/client";
import { agentRunModes, agentRunStatuses } from "@/lib/constants/agent-runs";
import {
  AGENT_RUN_MODE_LABELS,
  AGENT_RUN_STATUS_LABELS,
  type AgentRunListItem,
  type AgentRunPage,
} from "@/lib/schemas/agent-runs";

/** Os filtros moram na URL: o link do editor já chega com o agente, e voltar mantém a lista. */
const FILTERS = ["agentId", "mode", "status", "mine"] as const;

function useRuns(search: string) {
  const key = useAgentsKey();

  return useInfiniteQuery({
    queryKey: [...key, "runs", "list", search],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams(search);
      if (pageParam) params.set("cursor", pageParam);

      return apiFetch<AgentRunPage>(`/api/agents/runs?${params}`);
    },
    initialPageParam: "",
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    retry: false,
  });
}

function Row({ run }: { run: AgentRunListItem }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 py-3">
      <div className="min-w-0">
        <Link
          to={`/app/agentes/execucoes/${run.id}`}
          className="font-medium break-words text-foreground hover:underline"
        >
          {run.agentName}
        </Link>
        <p className="text-xs break-words text-muted-foreground">
          {run.userName ?? "Pessoa que saiu"} · {formatDateTime(run.createdAt)} ·{" "}
          {run.versionNumber === null ? "sem versão (rascunho)" : `v${run.versionNumber}`} ·{" "}
          {AGENT_RUN_MODE_LABELS[run.mode]}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>
          {run.steps} {run.steps === 1 ? "passo" : "passos"}
        </span>
        <span>{formatUsd(run.costMicroUsd)}</span>
        <RunStatusBadge status={run.status} />
      </div>
    </li>
  );
}

export function RunsList() {
  const [params, setParams] = useSearchParams();
  const agents = useAgentList();
  const filters = new URLSearchParams();
  for (const name of FILTERS) {
    const value = params.get(name);
    if (value) filters.set(name, value);
  }
  const query = useRuns(filters.toString());
  const runs = query.data?.pages.flatMap((page) => page.runs) ?? [];

  const set = (name: (typeof FILTERS)[number], value: string) => {
    const next = new URLSearchParams(filters);
    if (value) next.set(name, value);
    else next.delete(name);
    setParams(next, { replace: true });
  };
  const select = (name: (typeof FILTERS)[number], label: string, choices: Array<[string, string]>) => (
    <Field label={label}>
      {(id) => (
        <select
          id={id}
          className={SELECT_CLASS}
          value={filters.get(name) ?? ""}
          onChange={(event) => set(name, event.target.value)}
        >
          <option value="">Todos</option>
          {choices.map(([value, text]) => (
            <option key={value} value={value}>
              {text}
            </option>
          ))}
        </select>
      )}
    </Field>
  );

  if (query.isError && isAgentsBlock(query.error)) return <AgentsBlocked error={query.error} />;

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        {select(
          "agentId",
          "Agente",
          (agents.data?.agents ?? []).map((agent) => [agent.id, agent.name]),
        )}
        {select("mode", "Modo", agentRunModes.map((mode) => [mode, AGENT_RUN_MODE_LABELS[mode]]))}
        {select(
          "status",
          "Situação",
          agentRunStatuses.map((status) => [status, AGENT_RUN_STATUS_LABELS[status]]),
        )}
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={filters.get("mine") === "true"}
          onChange={(event) => set("mine", event.target.checked ? "true" : "")}
        />
        Só as minhas
      </label>

      <QueryState {...query}>
        {runs.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">Nenhuma execução</p>
        ) : (
          <Card>
            <CardContent>
              <ul className="divide-y divide-border">
                {runs.map((run) => (
                  <Row key={run.id} run={run} />
                ))}
              </ul>
            </CardContent>
          </Card>
        )}
        {query.hasNextPage ? (
          <div className="mt-3 flex justify-center">
            <Button
              variant="outline"
              disabled={query.isFetchingNextPage}
              onClick={() => void query.fetchNextPage()}
            >
              Carregar mais
            </Button>
          </div>
        ) : null}
      </QueryState>
    </div>
  );
}
