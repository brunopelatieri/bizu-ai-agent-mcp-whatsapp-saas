import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { PageTitle, QueryState } from "@/components/admin/query-state";
import { useAgentList, useAgentMutation } from "@/components/agents/agents-api";
import {
  AgentsAccess,
  AgentsBlocked,
  isAgentsBlock,
  useWriteBlock,
} from "@/components/agents/agents-gate";
import { useCan } from "@/components/auth/can";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AGENT_LIMITS, AGENT_STATUS_LABELS, AGENT_SURFACE_LABELS } from "@/lib/agents/limits";

function NewAgentDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const create = useAgentMutation<{ id: string }>({ success: "Agente criado." });
  const navigate = useNavigate();

  function submit(event: React.FormEvent) {
    event.preventDefault();
    create.mutate(
      { path: "/api/agents", method: "POST", body: { name, description } },
      { onSuccess: ({ id }) => navigate(`/app/agentes/${id}`) },
    );
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Novo agente</DialogTitle>
            <DialogDescription>Ele nasce em rascunho; você escreve e publica.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-1.5">
            <Label htmlFor="agent-name">Nome</Label>
            <Input
              id="agent-name"
              value={name}
              maxLength={AGENT_LIMITS.name}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="agent-description">Para que serve (opcional)</Label>
            <Textarea
              id="agent-description"
              value={description}
              maxLength={AGENT_LIMITS.description}
              onChange={(event) => setDescription(event.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button type="submit" disabled={!name.trim() || create.isPending}>
              Criar
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AgentList() {
  const list = useAgentList();
  const can = useCan();
  const blocked = useWriteBlock();
  const [creating, setCreating] = useState(false);
  const canCreate = can("agent", "manage") && !blocked;

  if (list.isError && isAgentsBlock(list.error)) return <AgentsBlocked error={list.error} />;

  return (
    <QueryState {...list}>
      <div className="flex flex-wrap items-center justify-end gap-3">
        <Link to="/app/agentes/execucoes" className="text-sm text-primary hover:underline">
          Execuções
        </Link>
        {canCreate ? <Button onClick={() => setCreating(true)}>Novo agente</Button> : null}
      </div>
      {blocked ? <p className="text-sm text-muted-foreground">{blocked}</p> : null}

      {list.data?.agents.length ? (
        <Card>
          <CardContent>
            <ul className="divide-y divide-border">
              {list.data.agents.map((item) => (
                <li key={item.id} className="flex flex-wrap items-center justify-between gap-3 py-3">
                  <div className="min-w-0">
                    <Link
                      to={`/app/agentes/${item.id}`}
                      className="font-medium text-foreground hover:underline"
                    >
                      {item.name}
                    </Link>
                    <p className="truncate text-sm text-muted-foreground">
                      {item.description || "Sem descrição"}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    {item.surfaces.map((surface) => (
                      <Badge key={surface} variant="outline">
                        {AGENT_SURFACE_LABELS[surface]}
                      </Badge>
                    ))}
                    <Badge variant={item.status === "published" ? "default" : "secondary"}>
                      {AGENT_STATUS_LABELS[item.status]}
                      {item.activeVersion ? ` · v${item.activeVersion}` : ""}
                    </Badge>
                  </div>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
      ) : (
        <p className="py-10 text-center text-sm text-muted-foreground">Nenhum agente ainda</p>
      )}
      {creating ? <NewAgentDialog open onClose={() => setCreating(false)} /> : null}
    </QueryState>
  );
}

export function AgentsPage() {
  return (
    <div className="max-w-4xl space-y-4">
      <PageTitle
        title="Agentes"
        description="Assistentes com instruções e limites próprios. Um agente nunca pode mais do que quem o usa."
      />
      <AgentsAccess>
        <AgentList />
      </AgentsAccess>
    </div>
  );
}
