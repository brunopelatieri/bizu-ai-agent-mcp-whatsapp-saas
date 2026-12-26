import { useState } from "react";
import { Link, useParams } from "react-router";
import { QueryState } from "@/components/admin/query-state";
import { AgentActions, AgentIdentity } from "@/components/agents/agent-header";
import { VersionHistory } from "@/components/agents/agent-versions";
import { useAgent } from "@/components/agents/agents-api";
import {
  AgentsAccess,
  AgentsBlocked,
  isAgentsBlock,
  useWriteBlock,
} from "@/components/agents/agents-gate";
import { DraftEditor } from "@/components/agents/draft-editor";
import { EditorColumns } from "@/components/agents/editor-columns";
import { type DraftSaveState, Playground } from "@/components/agents/playground";
import { useAgentTuning } from "@/components/agents/tuning-slot";
import { useCan } from "@/components/auth/can";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AGENT_SURFACE_LABELS } from "@/lib/agents/limits";
import type { AgentDetail } from "@/lib/schemas/agent";

/** Para quem só lê: a versão publicada, sem rascunho. */
function Published({ agent }: { agent: AgentDetail }) {
  const version = agent.activeVersion;

  if (!version) {
    return <p className="text-sm text-muted-foreground">Este agente ainda não foi publicado.</p>;
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Versão ativa: v{version.number}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          {version.definition.surfaces.map((surface) => AGENT_SURFACE_LABELS[surface]).join(", ") ||
            "Não roda em lugar nenhum."}
        </p>
        <pre className="whitespace-pre-wrap rounded-md bg-muted p-3">
          {version.definition.instructions}
        </pre>
      </CardContent>
    </Card>
  );
}

function AgentView({ id }: { id: string }) {
  const query = useAgent(id);
  const can = useCan();
  const blocked = useWriteBlock();
  /** Muda ao recarregar ou voltar a uma versão: o editor recomeça do que está no banco. */
  const [generation, setGeneration] = useState(0);
  const [saveState, setSaveState] = useState<DraftSaveState>("saved");
  const [compare, setCompare] = useState(false);
  const agent = query.data?.agent;
  const manage = can("agent", "manage");
  const tuning = useAgentTuning();
  const [tab, setTab] = useState<"editor" | "examples">("editor");
  const reload = () => void query.refetch().then(() => setGeneration((value) => value + 1));

  if (query.isError && isAgentsBlock(query.error)) return <AgentsBlocked error={query.error} />;

  return (
    <QueryState {...query}>
      {agent ? (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h1 className="min-w-0 break-words text-2xl font-bold tracking-tight text-foreground">
              {agent.name}
            </h1>
            <Link
              to={`/app/agentes/execucoes?agentId=${agent.id}`}
              className="text-sm text-primary hover:underline"
            >
              Execuções
            </Link>
          </div>
          {manage ? <AgentActions agent={agent} /> : null}
          {manage && blocked ? <p className="text-sm text-muted-foreground">{blocked}</p> : null}
          {tuning ? (
            <fieldset className="flex gap-2 border-b border-border pb-2">
              <legend className="sr-only">Partes do agente</legend>
              {(
                [
                  ["editor", "Editor"],
                  ["examples", "Exemplos"],
                ] as const
              ).map(([name, label]) => (
                <Button
                  key={name}
                  type="button"
                  variant={tab === name ? "default" : "ghost"}
                  aria-pressed={tab === name}
                  onClick={() => setTab(name)}
                >
                  {label}
                </Button>
              ))}
            </fieldset>
          ) : null}
          {tuning && tab === "examples" ? (
            <tuning.ExamplesPanel agentId={agent.id} disabled={Boolean(blocked)} />
          ) : null}
          {/* O editor fica montado: trocar de aba não perde a conversa de teste nem o que se digita. */}
          <div className={tuning && tab !== "editor" ? "hidden" : "space-y-4"}>
            {manage ? (
              <EditorColumns
                compare={compare}
                definition={
                  <>
                    <DraftEditor
                      key={`editor-${generation}`}
                      agent={agent}
                      onReload={reload}
                      onSaveState={setSaveState}
                    />
                    {/* A chave é o que se edita aqui: salvar o rascunho não apaga o que se digita. */}
                    <AgentIdentity
                      key={JSON.stringify([agent.name, agent.description, agent.slug])}
                      agent={agent}
                      disabled={Boolean(blocked)}
                    />
                    <VersionHistory id={id} canRestore={!blocked} onRestored={reload} />
                  </>
                }
                test={
                  <Playground
                    agent={agent}
                    saveState={saveState}
                    compare={compare}
                    onCompare={setCompare}
                  />
                }
              />
            ) : (
              <>
                <Published agent={agent} />
                <VersionHistory id={id} canRestore={false} onRestored={reload} />
              </>
            )}
          </div>
        </div>
      ) : null}
    </QueryState>
  );
}

export function AgentEditorPage() {
  const { id = "" } = useParams();
  const can = useCan();

  return (
    <div className={can("agent", "manage") ? "max-w-7xl space-y-4" : "max-w-3xl space-y-4"}>
      <Link to="/app/agentes" className="text-sm text-primary hover:underline">
        ← Agentes
      </Link>
      <AgentsAccess>
        <AgentView key={id} id={id} />
      </AgentsAccess>
    </div>
  );
}
