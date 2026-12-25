import { useCallback, useEffect, useRef, useState } from "react";
import { useAgentMutation } from "@/components/agents/agents-api";
import { ApiError } from "@/lib/api/client";
import { type AgentDefinition, agentDefinitionSchema } from "@/lib/schemas/agent";
import type { AgentIssue } from "@/lib/agents/validate";

const DELAY_MS = 1_200;

type Saved = { draftUpdatedAt: string; issues: AgentIssue[] };

/**
 * O rascunho em edição, gravado sozinho. A data do que está no banco vai em cada gravação: se outra
 * pessoa salvou no meio, o servidor responde 409 e nada é sobrescrito.
 */
export function useDraft(
  id: string,
  initial: { definition: AgentDefinition; updatedAt: string; issues: AgentIssue[] },
  editable: boolean,
) {
  const [definition, setDefinition] = useState(initial.definition);
  const [issues, setIssues] = useState(initial.issues);
  const [revision, setRevision] = useState(0);
  const [savedRevision, setSavedRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const updatedAt = useRef(initial.updatedAt);
  /** A revisão que falhou: não se tenta de novo até a pessoa mudar algo. */
  const failed = useRef(-1);
  const save = useAgentMutation<Saved>({ silent: true });
  const mutate = save.mutateAsync;
  const dirty = revision !== savedRevision;

  const change = useCallback((changes: Partial<AgentDefinition>) => {
    setDefinition((current) => ({ ...current, ...changes }));
    setRevision((value) => value + 1);
  }, []);

  useEffect(() => {
    if (!editable || !dirty || saving || conflict || failed.current === revision) return;

    const timer = setTimeout(async () => {
      const parsed = agentDefinitionSchema.safeParse(definition);
      if (!parsed.success) {
        failed.current = revision;
        setError(parsed.error.issues[0]?.message ?? "Há um campo inválido.");
        return;
      }

      setSaving(true);
      try {
        const saved = await mutate({
          path: `/api/agents/${id}/draft`,
          method: "PUT",
          body: { definition: parsed.data, draftUpdatedAt: updatedAt.current },
        });
        updatedAt.current = saved.draftUpdatedAt;
        setIssues(saved.issues);
        setSavedRevision(revision);
        setError(null);
      } catch (failure) {
        failed.current = revision;
        if (failure instanceof ApiError && failure.code === "AGENT_DRAFT_CONFLICT") {
          setConflict(true);
        } else {
          setError((failure as Error).message);
        }
      } finally {
        setSaving(false);
      }
    }, DELAY_MS);

    return () => clearTimeout(timer);
  }, [conflict, definition, dirty, editable, id, mutate, revision, saving]);

  /** O que falta gravar, para quem sai da tela antes do salvamento. */
  const pending = useRef<AgentDefinition | null>(null);
  pending.current = editable && dirty && !conflict ? definition : null;

  useEffect(
    () => () => {
      const parsed = pending.current && agentDefinitionSchema.safeParse(pending.current);
      if (!parsed?.success) return;

      // Data velha (outra gravação passou na frente) é recusada pelo servidor: nada se perde lá.
      void mutate({
        path: `/api/agents/${id}/draft`,
        method: "PUT",
        body: { definition: parsed.data, draftUpdatedAt: updatedAt.current },
      }).catch(() => {});
    },
    [id, mutate],
  );

  // Sair com alteração ainda não gravada pede confirmação do navegador.
  useEffect(() => {
    if (!dirty) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);

    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  return { definition, change, issues, dirty, saving, error, conflict };
}
