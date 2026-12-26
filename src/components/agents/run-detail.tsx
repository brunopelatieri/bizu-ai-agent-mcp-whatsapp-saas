import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { QueryState } from "@/components/admin/query-state";
import { useAgentMutation, useAgentsKey } from "@/components/agents/agents-api";
import { AgentsBlocked, isAgentsBlock } from "@/components/agents/agents-gate";
import { formatDateTime, formatMs, formatNumber, formatUsd } from "@/components/agents/run-format";
import { RunStatusBadge } from "@/components/agents/run-status";
import { RunSteps } from "@/components/agents/run-steps";
import { useAgentTuning } from "@/components/agents/tuning-slot";
import { Markdown } from "@/components/ai/markdown";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiFetch } from "@/lib/api/client";
import { AGENT_RUN_MODE_LABELS, type AgentRunDetail } from "@/lib/schemas/agent-runs";

const POLL_MS = 2_000;

function Actions({ run }: { run: AgentRunDetail }) {
  const stop = useAgentMutation<{ stopping: boolean }>();
  const erase = useAgentMutation({ success: "Conteúdo apagado." });
  const [confirming, setConfirming] = useState(false);
  const base = `/api/agents/runs/${run.id}`;
  const tuning = useAgentTuning();
  // O servidor confere de novo: teste, só quem rodou; o resto, quem lê o conteúdo.
  const promotable =
    run.mode === "playground"
      ? run.mine
      : (run.mode === "action" || run.mode === "trigger") && !run.contentHidden;

  return (
    <div className="flex flex-wrap gap-2 empty:hidden">
      {run.status === "running" ? (
        <Button
          variant="outline"
          disabled={stop.isPending}
          onClick={() =>
            stop.mutate(
              { path: `${base}/stop`, method: "POST" },
              {
                onSuccess: ({ stopping }) =>
                  toast.info(stopping ? "Parando…" : "A execução já tinha terminado."),
              },
            )
          }
        >
          Parar
        </Button>
      ) : null}
      {tuning && promotable && run.agentId && run.input !== null && run.status !== "running" ? (
        <tuning.PromoteRun
          runId={run.id}
          input={run.input}
          output={run.output ?? ""}
          fromRecord={run.mode !== "playground"}
        />
      ) : null}
      {run.canErase ? (
        <Button variant="destructive" onClick={() => setConfirming(true)}>
          Apagar conteúdo agora
        </Button>
      ) : null}
      <ConfirmDialog
        open={confirming}
        title="Apagar conteúdo"
        description="O pedido, a resposta e o conteúdo dos passos desta execução serão apagados. Os números ficam. Não dá para desfazer."
        confirmLabel="Apagar"
        pending={erase.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() =>
          erase.mutate(
            { path: `${base}/content`, method: "DELETE" },
            { onSettled: () => setConfirming(false) },
          )
        }
      />
    </div>
  );
}

/** Por que não há texto para mostrar. `null`: o que houver aparece. */
function contentNotice(run: AgentRunDetail) {
  if (run.contentPrunedAt) return "Conteúdo removido.";
  if (run.mode === "chat") return "O conteúdo fica na conversa de quem a teve.";
  if (run.contentHidden) {
    return "O conteúdo desta execução só é visível para quem a rodou e para o proprietário.";
  }

  return null;
}

function Detail({ run }: { run: AgentRunDetail }) {
  const notice = contentNotice(run);
  const duration = run.finishedAt
    ? formatMs(new Date(run.finishedAt).getTime() - new Date(run.createdAt).getTime())
    : null;
  const facts: Array<[string, string]> = [
    ["Quem rodou", run.userName ?? "Pessoa que saiu"],
    ["Quando", formatDateTime(run.createdAt)],
    ["Modo", `${AGENT_RUN_MODE_LABELS[run.mode]}${run.dryRun ? " (simulação)" : ""}`],
    ["Versão", run.versionNumber === null ? "sem versão (rascunho)" : `v${run.versionNumber}`],
    ["Modelo", run.modelRef],
    ["Passos", formatNumber(run.steps)],
    ["Chamadas de ferramenta", formatNumber(run.toolCalls)],
    ["Tokens", `${formatNumber(run.inputTokens)} de entrada, ${formatNumber(run.outputTokens)} de saída`],
    ["Custo", formatUsd(run.costMicroUsd)],
    ...(duration ? [["Duração", duration] as [string, string]] : []),
  ];

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <h1 className="min-w-0 text-2xl font-bold tracking-tight break-words text-foreground">
          {run.agentName}
        </h1>
        <span aria-live="polite">
          <RunStatusBadge status={run.status} />
        </span>
      </div>
      <Actions run={run} />
      <Card>
        <CardContent className="text-sm">
          <dl className="grid gap-2 sm:grid-cols-2">
            {facts.map(([label, value]) => (
              <div key={label} className="min-w-0">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="break-words">{value}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
      {notice ? <p className="text-sm text-muted-foreground">{notice}</p> : null}
      {run.input ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Pedido</CardTitle>
          </CardHeader>
          <CardContent className="text-sm break-words whitespace-pre-wrap">{run.input}</CardContent>
        </Card>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Passos</CardTitle>
        </CardHeader>
        <CardContent className="text-sm">
          {run.timeline.length === 0 ? (
            <p className="text-muted-foreground">Nenhum passo registrado.</p>
          ) : (
            <RunSteps steps={run.timeline} />
          )}
        </CardContent>
      </Card>
      {run.output ? (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Resposta</CardTitle>
          </CardHeader>
          <CardContent className="text-sm">
            <Markdown text={run.output} />
          </CardContent>
        </Card>
      ) : null}
    </div>
  );
}

export function RunDetail({ runId }: { runId: string }) {
  const key = useAgentsKey();
  const query = useQuery({
    queryKey: [...key, "runs", "detail", runId],
    queryFn: () => apiFetch<{ run: AgentRunDetail }>(`/api/agents/runs/${runId}`),
    retry: false,
    refetchInterval: ({ state }) => (state.data?.run.status === "running" ? POLL_MS : false),
  });

  if (query.isError && isAgentsBlock(query.error)) return <AgentsBlocked error={query.error} />;

  return (
    <QueryState {...query}>{query.data ? <Detail run={query.data.run} /> : null}</QueryState>
  );
}
