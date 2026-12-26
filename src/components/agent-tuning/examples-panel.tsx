import { useQuery } from "@tanstack/react-query";
import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { useState } from "react";
import { QueryState } from "@/components/admin/query-state";
import { useAgentMutation, useAgentsKey } from "@/components/agents/agents-api";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { AGENT_EXAMPLE_LIMITS } from "@/lib/agents/limits";
import { apiFetch } from "@/lib/api/client";
import {
  AGENT_EXAMPLE_SOURCE_LABELS,
  AGENT_EXAMPLE_STATUS_LABELS,
  type AgentExampleList,
  type AgentExampleView,
} from "@/lib/schemas/agent-tuning";
import { ExampleForm, PersonalDataWarning } from "./example-form";
import { ImportExamples } from "./import-examples";

const number = (value: number) => value.toLocaleString("pt-BR");

function Text({ label, children }: { label: string; children: string }) {
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted-foreground">{label}</p>
      <p className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words rounded-md bg-muted p-2">
        {children}
      </p>
    </div>
  );
}

function Example({
  example,
  base,
  disabled,
  move,
}: {
  example: AgentExampleView;
  base: string;
  disabled: boolean;
  /** Só nos aprovados: sobe (-1) ou desce (1). `null` na ponta. */
  move: { up: (() => void) | null; down: (() => void) | null } | null;
}) {
  const [editing, setEditing] = useState(false);
  const [removing, setRemoving] = useState(false);
  const change = useAgentMutation();
  const path = `${base}/${example.id}`;
  const approved = example.status === "approved";
  const busy = disabled || change.isPending;

  return (
    <Card>
      <CardContent className="space-y-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant={approved ? "default" : "outline"}>
            {AGENT_EXAMPLE_STATUS_LABELS[example.status]}
          </Badge>
          {approved ? (
            <span className={example.inPrompt ? "text-foreground" : "text-destructive"}>
              {example.inPrompt ? "Entra nas instruções" : "Fica de fora: não cabe no limite"}
            </span>
          ) : null}
          <span className="text-muted-foreground">
            {AGENT_EXAMPLE_SOURCE_LABELS[example.source]}
            {example.approvedByName ? ` · aprovado por ${example.approvedByName}` : ""}
          </span>
        </div>

        {editing ? (
          <>
            {approved ? (
              <p className="text-muted-foreground">
                Mudar o texto volta o exemplo para rascunho: aprove de novo para ele valer.
              </p>
            ) : null}
            <ExampleForm
              initial={example}
              pending={change.isPending}
              submitLabel="Salvar"
              onCancel={() => setEditing(false)}
              onSubmit={(body) =>
                change.mutate(
                  { path, method: "PATCH", body },
                  { onSuccess: () => setEditing(false) },
                )
              }
            />
          </>
        ) : (
          <>
            <Text label="Pedido">{example.input}</Text>
            <Text label="Resposta ideal">{example.output}</Text>
            <PersonalDataWarning kinds={example.piiFlags} />
            <div className="flex flex-wrap gap-2">
              {approved ? null : (
                <Button
                  size="sm"
                  disabled={busy}
                  onClick={() =>
                    change.mutate({
                      path: `${path}/approve`,
                      method: "POST",
                      body: { contentHash: example.contentHash },
                    })
                  }
                >
                  Aprovar
                </Button>
              )}
              <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditing(true)}>
                Editar
              </Button>
              {example.status === "archived" ? null : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => change.mutate({ path: `${path}/archive`, method: "POST" })}
                >
                  Arquivar
                </Button>
              )}
              <Button size="sm" variant="destructive" disabled={busy} onClick={() => setRemoving(true)}>
                Excluir
              </Button>
              {move ? (
                <>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Subir na ordem"
                    disabled={busy || !move.up}
                    onClick={() => move.up?.()}
                  >
                    <ArrowUpIcon />
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="ghost"
                    aria-label="Descer na ordem"
                    disabled={busy || !move.down}
                    onClick={() => move.down?.()}
                  >
                    <ArrowDownIcon />
                  </Button>
                </>
              ) : null}
            </div>
          </>
        )}
      </CardContent>
      <ConfirmDialog
        open={removing}
        title="Excluir exemplo"
        description="O pedido e a resposta serão apagados. Não dá para desfazer."
        confirmLabel="Excluir"
        pending={change.isPending}
        onCancel={() => setRemoving(false)}
        onConfirm={() =>
          change.mutate({ path, method: "DELETE" }, { onSettled: () => setRemoving(false) })
        }
      />
    </Card>
  );
}

function Examples({
  list,
  agentId,
  disabled,
}: {
  list: AgentExampleList;
  agentId: string;
  disabled: boolean;
}) {
  const base = `/api/agents/${agentId}/examples`;
  const [adding, setAdding] = useState(false);
  const create = useAgentMutation<{ id: string }>({ success: "Exemplo salvo como rascunho." });
  const order = useAgentMutation();
  const approved = list.examples.filter(({ status }) => status === "approved").map(({ id }) => id);

  const swap = (from: number, to: number) => () => {
    const ids = [...approved];
    const moved = ids[from];
    const other = ids[to];
    if (!moved || !other) return;
    ids[from] = other;
    ids[to] = moved;
    order.mutate({ path: `${base}/order`, method: "PUT", body: { ids } });
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground" role="status">
        Entram {list.prompt.count} de {AGENT_EXAMPLE_LIMITS.inPrompt} exemplos,{" "}
        {number(list.prompt.characters)} de {number(AGENT_EXAMPLE_LIMITS.promptChars)} caracteres.
      </p>

      {adding ? (
        <Card>
          <CardContent>
            <ExampleForm
              pending={create.isPending}
              submitLabel="Salvar como rascunho"
              onCancel={() => setAdding(false)}
              onSubmit={(body) =>
                create.mutate(
                  { path: base, method: "POST", body },
                  { onSuccess: () => setAdding(false) },
                )
              }
            />
          </CardContent>
        </Card>
      ) : (
        <Button disabled={disabled} onClick={() => setAdding(true)}>
          Novo exemplo
        </Button>
      )}

      {list.examples.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nenhum exemplo ainda. Um exemplo é um pedido com a resposta que você gostaria de receber:
          ajuda o agente a acertar o formato e o tom.
        </p>
      ) : (
        <ul className="space-y-3">
          {list.examples.map((example) => {
            const at = approved.indexOf(example.id);

            return (
              <li key={example.id}>
                <Example
                  example={example}
                  base={base}
                  disabled={disabled || order.isPending}
                  move={
                    at < 0 || approved.length < 2
                      ? null
                      : {
                          up: at > 0 ? swap(at, at - 1) : null,
                          down: at < approved.length - 1 ? swap(at, at + 1) : null,
                        }
                  }
                />
              </li>
            );
          })}
        </ul>
      )}

      <ImportExamples agentId={agentId} disabled={disabled} />
    </div>
  );
}

export function ExamplesPanel({ agentId, disabled }: { agentId: string; disabled: boolean }) {
  const key = useAgentsKey();
  const query = useQuery({
    queryKey: [...key, "examples", agentId],
    queryFn: () => apiFetch<AgentExampleList>(`/api/agents/${agentId}/examples`),
    retry: false,
  });

  return (
    <div className="max-w-3xl space-y-4">
      <p className="text-sm text-muted-foreground">
        Exemplo aprovado vai ao provedor de IA em toda execução deste agente. Aprovar, editar ou
        arquivar vale na próxima execução, sem publicar versão: teste o agente depois de mexer aqui.
      </p>
      <QueryState {...query}>
        {query.data ? (
          <Examples list={query.data} agentId={agentId} disabled={disabled} />
        ) : null}
      </QueryState>
    </div>
  );
}
