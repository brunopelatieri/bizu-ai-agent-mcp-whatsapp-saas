import { useEffect, useState } from "react";
import { QueryState } from "@/components/admin/query-state";
import {
  InstructionsBlock,
  KnowledgeBlock,
  LimitsBlock,
  ModelBlock,
  ReplyBlock,
  SubagentsBlock,
  SurfacesBlock,
  ToolsBlock,
} from "@/components/agents/agent-form";
import { PublishDialog } from "@/components/agents/agent-versions";
import { useAgentOptions } from "@/components/agents/agents-api";
import { useWriteBlock } from "@/components/agents/agents-gate";
import type { DraftSaveState } from "@/components/agents/playground";
import { useDraft } from "@/components/agents/use-draft";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { AGENT_STATUS_LABELS } from "@/lib/agents/limits";
import type { AgentDetail, AgentOptions } from "@/lib/schemas/agent";

type EditorProps = {
  agent: AgentDetail;
  onReload: () => void;
  onSaveState: (state: DraftSaveState) => void;
};

export function DraftEditor({ agent, onReload, onSaveState }: EditorProps) {
  const draft = agent.draft;
  const options = useAgentOptions(agent.id, Boolean(draft));
  if (!draft) return null;

  return (
    <QueryState {...options}>
      {options.data ? (
        <Form
          agent={agent}
          draft={draft}
          options={options.data}
          onReload={onReload}
          onSaveState={onSaveState}
        />
      ) : null}
    </QueryState>
  );
}

function Form({
  agent,
  draft,
  options,
  onReload,
  onSaveState,
}: EditorProps & { draft: NonNullable<AgentDetail["draft"]>; options: AgentOptions }) {
  const editable = !useWriteBlock();
  const [publishing, setPublishing] = useState(false);
  const state = useDraft(agent.id, draft, editable);
  const props = { definition: state.definition, change: state.change, disabled: !editable };
  const pending = state.dirty || state.saving;
  const status = state.saving
    ? "Salvando…"
    : state.dirty
      ? "Alterações por salvar"
      : "Rascunho salvo";
  // Com erro ou conflito o salvamento não anda: não há o que esperar.
  const saveState: DraftSaveState = !editable || !pending
    ? "saved"
    : state.error || state.conflict
      ? "unsaved"
      : "saving";

  useEffect(() => {
    onSaveState(saveState);
  }, [onSaveState, saveState]);
  // Quem sai grava o que faltava (`useDraft`): o próximo editor começa do zero.
  useEffect(() => () => onSaveState("saved"), [onSaveState]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={agent.status === "published" ? "default" : "secondary"}>
            {AGENT_STATUS_LABELS[agent.status]}
          </Badge>
          <span className="text-muted-foreground">
            {agent.activeVersion
              ? `Versão ativa: v${agent.activeVersion.number}`
              : "Nunca publicado"}
            {agent.activeVersion && (draft.hasChanges || state.dirty)
              ? " · rascunho com mudanças não publicadas"
              : ""}
          </span>
          <span className="text-muted-foreground" aria-live="polite">
            · {status}
          </span>
        </div>
        {editable && agent.status !== "archived" ? (
          <Button disabled={pending || Boolean(state.error)} onClick={() => setPublishing(true)}>
            Publicar
          </Button>
        ) : null}
      </div>

      {state.conflict ? (
        <div role="alert" className="rounded-lg border border-destructive p-3 text-sm">
          Outra pessoa salvou este rascunho. O que você digitou depois não foi gravado.{" "}
          <button type="button" className="font-medium text-primary underline" onClick={onReload}>
            Recarregar
          </button>
        </div>
      ) : null}
      {state.error ? (
        <p role="alert" className="text-sm text-destructive">
          Não foi possível salvar: {state.error}
        </p>
      ) : null}
      {state.issues.length > 0 ? (
        <ul className="rounded-lg bg-muted p-3 text-sm">
          {state.issues.map((issue) => (
            <li key={`${issue.code}-${issue.message}`}>{issue.message}</li>
          ))}
        </ul>
      ) : null}

      <InstructionsBlock {...props} />
      <ModelBlock {...props} options={options} />
      <ToolsBlock {...props} options={options} />
      <KnowledgeBlock {...props} options={options} />
      <SubagentsBlock {...props} options={options} />
      <LimitsBlock {...props} options={options} />
      <SurfacesBlock {...props} />
      <ReplyBlock {...props} />

      {publishing ? <PublishDialog id={agent.id} onClose={() => setPublishing(false)} /> : null}
    </div>
  );
}
