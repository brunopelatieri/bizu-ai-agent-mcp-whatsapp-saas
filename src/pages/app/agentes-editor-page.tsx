import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Field } from "@/components/admin/field";
import { QueryState } from "@/components/admin/query-state";
import {
  InstructionsBlock,
  LimitsBlock,
  ModelBlock,
  ReplyBlock,
  SubagentsBlock,
  SurfacesBlock,
  ToolsBlock,
} from "@/components/agents/agent-form";
import { PublishDialog, VersionHistory } from "@/components/agents/agent-versions";
import { useAgent, useAgentMutation, useAgentOptions } from "@/components/agents/agents-api";
import {
  AgentsAccess,
  AgentsBlocked,
  isAgentsBlock,
  useWriteBlock,
} from "@/components/agents/agents-gate";
import { useDraft } from "@/components/agents/use-draft";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { useCan } from "@/components/auth/can";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AGENT_LIMITS, AGENT_STATUS_LABELS, AGENT_SURFACE_LABELS } from "@/lib/agents/limits";
import type { AgentDetail } from "@/lib/schemas/agent";
import { useAuth } from "@/providers/auth-provider";

function Identity({ agent, disabled }: { agent: AgentDetail; disabled: boolean }) {
  const [name, setName] = useState(agent.name);
  const [description, setDescription] = useState(agent.description);
  const [slug, setSlug] = useState(agent.slug);
  const save = useAgentMutation({ success: "Identificação salva." });
  const changed = name !== agent.name || description !== agent.description || slug !== agent.slug;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Identificação</CardTitle>
      </CardHeader>
      <CardContent>
        <fieldset disabled={disabled} className="space-y-3 text-sm">
          <Field label="Nome">
            {(id) => (
              <Input
                id={id}
                value={name}
                maxLength={AGENT_LIMITS.name}
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <Field label="Para que serve">
            {(id) => (
              <Textarea
                id={id}
                value={description}
                maxLength={AGENT_LIMITS.description}
                onChange={(event) => setDescription(event.target.value)}
              />
            )}
          </Field>
          <Field label="Identificador" hint="Minúsculas, números e hífen.">
            {(id) => (
              <Input
                id={id}
                value={slug}
                maxLength={AGENT_LIMITS.slug}
                onChange={(event) => setSlug(event.target.value)}
              />
            )}
          </Field>
          {disabled ? null : (
            <Button
              variant="outline"
              disabled={!changed || !name.trim() || save.isPending}
              onClick={() =>
                save.mutate({
                  path: `/api/agents/${agent.id}`,
                  method: "PATCH",
                  body: { name, description, slug },
                })
              }
            >
              Salvar identificação
            </Button>
          )}
        </fieldset>
      </CardContent>
    </Card>
  );
}

/** Arquivar, restaurar, duplicar e excluir. Arquivar e excluir valem também em somente leitura. */
function Actions({ agent }: { agent: AgentDetail }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const blocked = useWriteBlock();
  const act = useAgentMutation<{ id?: string }>();
  const [deleting, setDeleting] = useState(false);
  const base = `/api/agents/${agent.id}`;
  // O suporte personificado só lê: nem os botões que valem em somente leitura.
  if (user?.impersonatedBy) return null;

  return (
    <div className="flex flex-wrap gap-2">
      {blocked ? null : (
        <Button
          variant="outline"
          disabled={act.isPending}
          onClick={() =>
            act.mutate(
              { path: `${base}/duplicate`, method: "POST" },
              { onSuccess: ({ id }) => navigate(`/app/agentes/${id}`) },
            )
          }
        >
          Duplicar
        </Button>
      )}
      {agent.status === "archived" ? (
        blocked ? null : (
          <Button
            variant="outline"
            disabled={act.isPending}
            onClick={() => act.mutate({ path: `${base}/restore`, method: "POST" })}
          >
            Restaurar
          </Button>
        )
      ) : (
        <Button
          variant="outline"
          disabled={act.isPending}
          onClick={() => act.mutate({ path: `${base}/archive`, method: "POST" })}
        >
          Arquivar
        </Button>
      )}
      <Button variant="destructive" onClick={() => setDeleting(true)}>
        Excluir
      </Button>
      <ConfirmDialog
        open={deleting}
        title="Excluir agente"
        description={`"${agent.name}" e todas as versões dele serão apagados. Não dá para desfazer.`}
        confirmLabel="Excluir"
        pending={act.isPending}
        onCancel={() => setDeleting(false)}
        // Pela promessa: recarregar o agente excluído dá 404 e desmonta este botão, e o retorno
        // passado a `mutate` não chega a rodar.
        onConfirm={() =>
          void act.mutateAsync({ path: base, method: "DELETE" }).then(
            () => navigate("/app/agentes"),
            () => setDeleting(false),
          )
        }
      />
    </div>
  );
}

function Editor({ agent, onReload }: { agent: AgentDetail; onReload: () => void }) {
  const draft = agent.draft;
  const blocked = useWriteBlock();
  const options = useAgentOptions(agent.id, Boolean(draft));
  const [publishing, setPublishing] = useState(false);
  if (!draft) return null;

  return (
    <QueryState {...options}>
      {options.data ? (
        <DraftEditor
          agent={agent}
          draft={draft}
          options={options.data}
          blocked={blocked}
          publishing={publishing}
          setPublishing={setPublishing}
          onReload={onReload}
        />
      ) : null}
    </QueryState>
  );
}

function DraftEditor({
  agent,
  draft,
  options,
  blocked,
  publishing,
  setPublishing,
  onReload,
}: {
  agent: AgentDetail;
  draft: NonNullable<AgentDetail["draft"]>;
  options: NonNullable<ReturnType<typeof useAgentOptions>["data"]>;
  blocked: string | null;
  publishing: boolean;
  setPublishing: (value: boolean) => void;
  onReload: () => void;
}) {
  const editable = !blocked;
  const state = useDraft(agent.id, draft, editable);
  const props = { definition: state.definition, change: state.change, disabled: !editable };
  const pending = state.dirty || state.saving;
  const status = state.saving
    ? "Salvando…"
    : state.dirty
      ? "Alterações por salvar"
      : "Rascunho salvo";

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
      <SubagentsBlock {...props} options={options} />
      <LimitsBlock {...props} options={options} />
      <SurfacesBlock {...props} />
      <ReplyBlock {...props} />

      {publishing ? <PublishDialog id={agent.id} onClose={() => setPublishing(false)} /> : null}
    </div>
  );
}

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
  const agent = query.data?.agent;
  const manage = can("agent", "manage");
  const reload = () => void query.refetch().then(() => setGeneration((value) => value + 1));

  if (query.isError && isAgentsBlock(query.error)) return <AgentsBlocked error={query.error} />;

  return (
    <QueryState {...query}>
      {agent ? (
        <div className="space-y-4">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">{agent.name}</h1>
          {manage ? <Actions agent={agent} /> : null}
          {manage && blocked ? <p className="text-sm text-muted-foreground">{blocked}</p> : null}
          {manage ? (
            <>
              <Editor key={`editor-${generation}`} agent={agent} onReload={reload} />
              {/* A chave é o que se edita aqui: salvar o rascunho não apaga o que se digita. */}
              <Identity
                key={JSON.stringify([agent.name, agent.description, agent.slug])}
                agent={agent}
                disabled={Boolean(blocked)}
              />
            </>
          ) : (
            <Published agent={agent} />
          )}
          <VersionHistory id={id} canRestore={manage && !blocked} onRestored={reload} />
        </div>
      ) : null}
    </QueryState>
  );
}

export function AgentEditorPage() {
  const { id = "" } = useParams();

  return (
    <div className="max-w-3xl space-y-4">
      <Link to="/app/agentes" className="text-sm text-primary hover:underline">
        ← Agentes
      </Link>
      <AgentsAccess>
        <AgentView key={id} id={id} />
      </AgentsAccess>
    </div>
  );
}
