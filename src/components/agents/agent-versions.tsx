import { useState } from "react";
import { QueryState } from "@/components/admin/query-state";
import { AGENT_FIELD_LABELS, SELECT_CLASS } from "@/components/agents/agent-fields";
import {
  useAgentMutation,
  useAgentVersion,
  useAgentVersions,
  usePublishPreview,
} from "@/components/agents/agents-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { AGENT_LIMITS } from "@/lib/agents/limits";
import type { AgentDefinition, AgentReachTool } from "@/lib/schemas/agent";

const fieldLabel = (field: string) =>
  AGENT_FIELD_LABELS[field as keyof AgentDefinition] ?? field;

const formatDateTime = (iso: string) => new Date(iso).toLocaleString("pt-BR");

const CATEGORY_LABELS: Record<string, string> = {
  read: "Pode ler",
  create: "Pode criar",
  write: "Pode editar",
  delete: "Pode pedir a exclusão de",
};

function Reach({ tools }: { tools: AgentReachTool[] }) {
  if (tools.length === 0) {
    return <p>Alcance: nenhuma ferramenta. O agente só conversa com o que receber.</p>;
  }
  const categories = [...new Set(tools.map((tool) => tool.category))];

  return (
    <ul>
      {categories.map((category) => (
        <li key={category}>
          {CATEGORY_LABELS[category] ?? category}:{" "}
          {tools
            .filter((tool) => tool.category === category)
            .map((tool) => tool.title)
            .join(", ")}
        </li>
      ))}
    </ul>
  );
}

export function PublishDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const query = usePublishPreview(id, true);
  const publish = useAgentMutation<{ version: { number: number } }>({ success: "Publicado." });
  const [note, setNote] = useState("");
  const preview = query.data?.preview;
  const refused = preview?.issues.filter((issue) => issue.level === "refuse") ?? [];
  const warnings = preview?.issues.filter((issue) => issue.level === "warn") ?? [];

  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Publicar</DialogTitle>
          <DialogDescription>A versão publicada é a que passa a valer.</DialogDescription>
        </DialogHeader>
        <QueryState {...query}>
          {preview ? (
            <div className="max-h-80 space-y-3 overflow-y-auto text-sm">
              <p>
                {preview.hasChanges
                  ? `Mudou: ${preview.changedFields.map(fieldLabel).join(", ")}.`
                  : "O rascunho é igual à versão ativa."}
              </p>
              <Reach tools={preview.reach} />
              {[...refused, ...warnings].map((issue) => (
                <p
                  key={`${issue.code}-${issue.message}`}
                  className={issue.level === "refuse" ? "text-destructive" : "text-muted-foreground"}
                >
                  {issue.message}
                </p>
              ))}
              <Textarea
                aria-label="Nota da versão"
                placeholder="Nota da versão (opcional)"
                value={note}
                maxLength={AGENT_LIMITS.changeNote}
                onChange={(event) => setNote(event.target.value)}
              />
            </div>
          ) : null}
        </QueryState>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancelar
          </Button>
          <Button
            disabled={!preview?.hasChanges || refused.length > 0 || publish.isPending}
            onClick={() =>
              preview &&
              publish.mutate(
                {
                  path: `/api/agents/${id}/publish`,
                  method: "POST",
                  body: {
                    definitionHash: preview.definitionHash,
                    ...(note.trim() ? { changeNote: note } : {}),
                  },
                },
                { onSuccess: onClose },
              )
            }
          >
            Publicar versão {(preview?.activeVersion ?? 0) + 1}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

const show = (value: unknown) =>
  value === null || value === ""
    ? "(vazio)"
    : typeof value === "string"
      ? value
      : JSON.stringify(value, null, 2);

/** Duas versões, campo a campo: só o que difere. */
function Compare({ id, from, to }: { id: string; from: string; to: string }) {
  const before = useAgentVersion(id, from);
  const after = useAgentVersion(id, to);
  const a = before.data?.version.definition;
  const b = after.data?.version.definition;
  if (!a || !b) return null;

  const changed = (Object.keys(AGENT_FIELD_LABELS) as Array<keyof AgentDefinition>).filter(
    (field) => JSON.stringify(a[field]) !== JSON.stringify(b[field]),
  );
  if (changed.length === 0) return <p>As duas versões são iguais.</p>;

  return (
    <dl className="space-y-3">
      {changed.map((field) => (
        <div key={field}>
          <dt className="font-medium">{AGENT_FIELD_LABELS[field]}</dt>
          <dd className="grid gap-2 sm:grid-cols-2">
            {[a[field], b[field]].map((value, side) => (
              <pre
                // biome-ignore lint/suspicious/noArrayIndexKey: são sempre os dois lados, fixos.
                key={side}
                className="max-h-48 overflow-auto rounded-md bg-muted p-2 text-xs whitespace-pre-wrap"
              >
                {show(value)}
              </pre>
            ))}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function VersionHistory({
  id,
  canRestore,
  onRestored,
}: {
  id: string;
  canRestore: boolean;
  onRestored: () => void;
}) {
  const query = useAgentVersions(id);
  const restore = useAgentMutation({ success: "Versão copiada para o rascunho." });
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const versions = query.data?.versions ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Versões</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <QueryState {...query}>
          {versions.length === 0 ? (
            <p className="text-muted-foreground">Nada publicado ainda.</p>
          ) : (
            <ul className="divide-y divide-border">
              {versions.map((version) => (
                <li key={version.id} className="flex items-start justify-between gap-3 py-2">
                  <div>
                    <p className="font-medium">
                      v{version.number} {version.active ? <Badge>ativa</Badge> : null}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {formatDateTime(version.publishedAt)}
                      {version.publishedBy ? ` · ${version.publishedBy}` : ""}
                    </p>
                    {version.changeNote ? <p>{version.changeNote}</p> : null}
                  </div>
                  {canRestore ? (
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={restore.isPending}
                      onClick={() =>
                        restore.mutate(
                          {
                            path: `/api/agents/${id}/versions/${version.id}/restore`,
                            method: "POST",
                          },
                          { onSuccess: onRestored },
                        )
                      }
                    >
                      Voltar a esta
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </QueryState>
        {versions.length > 1 ? (
          <div className="space-y-2">
            <p className="font-medium">Comparar</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {(
                [
                  ["Comparar a versão", from, setFrom],
                  ["com a versão", to, setTo],
                ] as const
              ).map(([label, value, set]) => (
                <select
                  key={label}
                  aria-label={label}
                  className={SELECT_CLASS}
                  value={value}
                  onChange={(event) => set(event.target.value)}
                >
                  <option value="">{label}</option>
                  {versions.map((version) => (
                    <option key={version.id} value={version.id}>
                      v{version.number}
                    </option>
                  ))}
                </select>
              ))}
            </div>
            {from && to ? <Compare id={id} from={from} to={to} /> : null}
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}
