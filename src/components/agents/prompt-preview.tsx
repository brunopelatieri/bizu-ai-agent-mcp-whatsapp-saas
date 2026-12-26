import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { QueryState } from "@/components/admin/query-state";
import { useAgentsKey } from "@/components/agents/agents-api";
import { formatNumber, formatUsd } from "@/components/agents/run-format";
import type { LaneRequest } from "@/components/agents/use-test-lane";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { apiFetch } from "@/lib/api/client";
import type { AgentPromptPreview } from "@/lib/schemas/agent-runs";

const CATEGORY_LABELS: Record<AgentPromptPreview["tools"][number]["category"], string> = {
  read: "Leitura",
  write: "Escrita",
  delete: "Exclusão",
};

function Preview({ preview }: { preview: AgentPromptPreview }) {
  const { model, tools, tokens, limits } = preview;

  return (
    <div className="min-w-0 space-y-3">
      <p className="text-muted-foreground">
        {preview.versionNumber === null ? "Rascunho salvo" : `Versão v${preview.versionNumber}`} ·{" "}
        {model.label}
        {model.tools ? "" : " (não usa ferramentas)"}
      </p>
      <p>
        Tokens estimados, sem o pedido: {formatNumber(tokens.instructions)} nas instruções e{" "}
        {formatNumber(tokens.tools)} nas ferramentas, de {formatNumber(model.contextTokens)} do
        modelo.
      </p>
      <p>
        Limites: {limits.maxSteps} passos, {limits.timeoutS} segundos,{" "}
        {formatUsd(limits.budgetMicroUsd)}.
      </p>
      <h3 className="font-medium">Instruções montadas</h3>
      <pre className="rounded-md bg-muted p-3 text-xs break-words whitespace-pre-wrap">
        {preview.instructions}
      </pre>
      <h3 className="font-medium">Ferramentas ({tools.length})</h3>
      {tools.length === 0 ? (
        <p className="text-muted-foreground">Nenhuma.</p>
      ) : (
        <ul className="space-y-2">
          {tools.map((tool) => (
            <li key={tool.name} className="rounded-lg border border-border p-2">
              <p className="flex flex-wrap items-center gap-2 font-medium">
                {tool.title} <Badge variant="outline">{CATEGORY_LABELS[tool.category]}</Badge>
              </p>
              <p className="text-xs break-words whitespace-pre-wrap text-muted-foreground">
                {tool.description}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PreviewDialog({
  agentId,
  request,
  onClose,
}: {
  agentId: string;
  request: LaneRequest;
  onClose: () => void;
}) {
  const key = useAgentsKey();
  const query = useQuery({
    queryKey: [...key, "model-preview", agentId, request],
    queryFn: () =>
      apiFetch<{ preview: AgentPromptPreview }>(`/api/agents/${agentId}/playground/preview`, {
        method: "POST",
        body: JSON.stringify(request),
      }),
    retry: false,
    // O rascunho muda: cada abertura monta de novo.
    gcTime: 0,
  });

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="max-h-[85svh] grid-cols-[minmax(0,1fr)] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>O que vai ao modelo</DialogTitle>
          <DialogDescription>Montado do mesmo jeito que o teste.</DialogDescription>
        </DialogHeader>
        <QueryState {...query}>
          {query.data ? <Preview preview={query.data.preview} /> : null}
        </QueryState>
      </DialogContent>
    </Dialog>
  );
}

export function PromptPreviewButton({
  agentId,
  request,
  disabled,
}: {
  agentId: string;
  request: LaneRequest;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button type="button" variant="outline" size="sm" disabled={disabled} onClick={() => setOpen(true)}>
        O que vai ao modelo
      </Button>
      {open ? (
        <PreviewDialog agentId={agentId} request={request} onClose={() => setOpen(false)} />
      ) : null}
    </>
  );
}
