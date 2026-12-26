import { useState } from "react";
import { useNavigate } from "react-router";
import { Field } from "@/components/admin/field";
import { useAgentMutation } from "@/components/agents/agents-api";
import { useWriteBlock } from "@/components/agents/agents-gate";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { AGENT_LIMITS } from "@/lib/agents/limits";
import type { AgentDetail } from "@/lib/schemas/agent";
import { useAuth } from "@/providers/auth-provider";

export function AgentIdentity({ agent, disabled }: { agent: AgentDetail; disabled: boolean }) {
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
export function AgentActions({ agent }: { agent: AgentDetail }) {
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

