import { useState } from "react";
import { useAdminMutation, useAdminQuery } from "@/components/admin/admin-api";
import { QueryState } from "@/components/admin/query-state";
import { IdentityDialog, type IdentityValues } from "@/components/privacy/identity-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import type { AdminAiModel, AiModelFields } from "@/lib/schemas/ai";
import { formatUsd } from "@/pages/admin/ai/format";
import { ModelForm } from "@/pages/admin/ai/model-form";
import { useAiProviders } from "@/pages/admin/ai/providers-tab";
import { useAuth } from "@/providers/auth-provider";

/** Escrita à espera da senha. O formulário continua montado: senha errada não perde o digitado. */
type Pending =
  | { kind: "save"; id: string | null; values: AiModelFields }
  | { kind: "remove"; model: AdminAiModel };

const price = (value: number | null) => (value === null ? "sem preço" : formatUsd(value));

export function ModelsTab() {
  const query = useAdminQuery<{ models: AdminAiModel[] }>("/api/admin/ai/models");
  const providers = useAiProviders();
  const [editing, setEditing] = useState<AdminAiModel | "new" | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const needsTotp = Boolean(useAuth().user?.twoFactorEnabled);
  const mutation = useAdminMutation(
    pending?.kind === "remove" ? "Modelo excluído." : "Modelo salvo.",
  );
  const models = query.data?.models ?? [];

  function confirm(identity: IdentityValues) {
    if (!pending) return;
    const done = {
      onSuccess: () => {
        setPending(null);
        setEditing(null);
      },
    };

    if (pending.kind === "remove") {
      const path = `/api/admin/ai/models/${pending.model.id}`;
      mutation.mutate({ path, method: "DELETE", body: { identity } }, done);
      return;
    }
    if (pending.id === null) {
      const body = { ...pending.values, identity };
      mutation.mutate({ path: "/api/admin/ai/models", method: "POST", body }, done);
      return;
    }
    // O provedor e o tipo não mudam na edição, e a API recusa as chaves.
    const { provider: _provider, kind: _kind, ...changes } = pending.values;
    mutation.mutate(
      {
        path: `/api/admin/ai/models/${pending.id}`,
        method: "PATCH",
        body: { ...changes, identity },
      },
      done,
    );
  }

  return (
    <QueryState {...query}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-muted-foreground">
            Preços em dólares por milhão de tokens. Sem preço de entrada e de saída, o modelo não roda com
            a chave da plataforma.
          </p>
          <Button disabled={!providers.data} onClick={() => setEditing("new")}>Cadastrar modelo</Button>
        </div>

        {editing ? (
          <ModelForm
            key={editing === "new" ? "new" : editing.id}
            model={editing === "new" ? null : editing}
            models={models}
            providers={providers.data?.providers ?? []}
            onSubmit={(values) =>
              setPending({ kind: "save", id: editing === "new" ? null : editing.id, values })
            }
            onCancel={() => setEditing(null)}
          />
        ) : null}

        <Card>
          <CardContent>
            {models.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                Nenhum modelo cadastrado. O assistente não responde até haver um modelo padrão.
              </p>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Modelo</TableHead>
                    <TableHead>Estado</TableHead>
                    <TableHead>Entrada / saída</TableHead>
                    <TableHead>Reserva</TableHead>
                    <TableHead>
                      <span className="sr-only">Ações</span>
                    </TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {models.map((model) => (
                    <TableRow key={model.id}>
                      <TableCell>
                        <p className="font-medium">{model.label}</p>
                        <p className="text-xs text-muted-foreground">
                          {model.modelId} ({model.provider})
                        </p>
                      </TableCell>
                      <TableCell className="space-x-1">
                        {model.kind === "embedding" ? <Badge variant="outline">Vetores</Badge> : null}
                        {model.isDefault ? <Badge>Padrão</Badge> : null}
                        <Badge variant={model.enabled ? "secondary" : "outline"}>
                          {model.enabled ? "Ligado" : "Desligado"}
                        </Badge>
                        {model.available ? null : (
                          <Badge variant="destructive">Provedor fora do ar neste servidor</Badge>
                        )}
                        {model.priced ? null : <Badge variant="destructive">Sem preço</Badge>}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {price(model.inputUsdPerMtok)} / {price(model.outputUsdPerMtok)}
                      </TableCell>
                      <TableCell>
                        {models.find(({ id }) => id === model.fallbackModelId)?.label ?? "Nenhuma"}
                      </TableCell>
                      <TableCell className="space-x-2 text-right">
                        <Button
                          size="sm"
                          variant="outline"
                          aria-label={`Editar ${model.label}`}
                          onClick={() => setEditing(model)}
                        >
                          Editar
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          aria-label={`Excluir ${model.label}`}
                          onClick={() => setPending({ kind: "remove", model })}
                        >
                          Excluir
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </CardContent>
        </Card>

        {pending ? (
          <IdentityDialog
            open
            title={pending.kind === "remove" ? "Excluir o modelo?" : "Salvar o modelo?"}
            description={
              pending.kind === "remove"
                ? `"${pending.model.label}" sai do catálogo e deixa de ser reserva de outros. O uso já medido continua no relatório.`
                : "O catálogo define com que modelo e a que custo todas as organizações conversam."
            }
            confirmLabel={pending.kind === "remove" ? "Excluir" : "Salvar"}
            confirmVariant={pending.kind === "remove" ? "destructive" : "default"}
            needsTotp={needsTotp}
            pending={mutation.isPending}
            onConfirm={confirm}
            onCancel={() => setPending(null)}
          />
        ) : null}
      </div>
    </QueryState>
  );
}
