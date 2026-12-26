import { useState } from "react";
import { Field } from "@/components/admin/field";
import { QueryState } from "@/components/admin/query-state";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { SELECT_CLASS } from "@/components/knowledge/create-base-dialog";
import { useKnowledgeMutation, useReindex } from "@/components/knowledge/knowledge-api";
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
import type { KnowledgeReindexView } from "@/lib/schemas/knowledge";

const number = new Intl.NumberFormat("pt-BR");
const dollars = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 4,
});
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });

const FAILURES: Record<string, string> = {
  AI_NO_MODEL: "o modelo novo não está disponível",
  AI_NO_KEY: "não há chave para o provedor do modelo novo",
  AI_KEY_INVALID: "o provedor recusou a chave",
  AI_NO_CREDIT: "o provedor está sem crédito",
};

const cost = (value: number | null) => {
  if (value === null) return "sem preço cadastrado para estimar o custo";

  return value > 0 && value < 0.0001
    ? "custo estimado abaixo de US$ 0,0001"
    : `custo estimado de ${dollars.format(value)}`;
};

function LastRun({ run }: { run: NonNullable<KnowledgeReindexView["lastRun"]> }) {
  const when = dateTime.format(new Date(run.at));

  if (run.outcome === "failed") {
    return (
      <p role="alert" className="text-destructive">
        A troca de {when} não terminou:{" "}
        {FAILURES[run.reason ?? ""] ?? "o provedor de vetores não respondeu"}. A base segue com o
        modelo anterior.
      </p>
    );
  }

  return (
    <p className="text-muted-foreground">
      {run.outcome === "done" ? `Modelo trocado em ${when}.` : `Troca cancelada em ${when}.`}
    </p>
  );
}

function Running({ baseId, view }: { baseId: string; view: KnowledgeReindexView }) {
  const cancel = useKnowledgeMutation("Troca cancelada.");
  const [confirming, setConfirming] = useState(false);

  return (
    <div className="space-y-2" aria-live="polite">
      <p>
        Trocando para <strong>{view.nextModel?.label}</strong>: {number.format(view.done)} de{" "}
        {number.format(view.chunks)} trechos preparados.
      </p>
      <progress
        aria-label="Andamento da troca de modelo"
        className="h-2 w-full accent-primary"
        value={view.done}
        max={Math.max(view.chunks, 1)}
      />
      <p className="text-muted-foreground">
        A busca segue com o modelo atual até terminar. Se o limite de uso de IA do dia acabar, a
        troca continua sozinha depois.
      </p>
      <Button variant="outline" disabled={cancel.isPending} onClick={() => setConfirming(true)}>
        Cancelar troca
      </Button>
      <ConfirmDialog
        open={confirming}
        title="Cancelar a troca de modelo?"
        description="O que já foi preparado é descartado, o gasto não volta, e esta base só poderá trocar de modelo de novo 24 horas depois do início desta troca."
        confirmLabel="Descartar a troca"
        pending={cancel.isPending}
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          cancel.mutate({ path: `/bases/${baseId}/reindex/cancel`, method: "POST" });
          setConfirming(false);
        }}
      />
    </div>
  );
}

function Choose({ baseId, view }: { baseId: string; view: KnowledgeReindexView }) {
  const start = useKnowledgeMutation("Troca de modelo iniciada.");
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState("");
  const option = view.options.find((item) => item.ref === picked) ?? view.options[0];

  if (!option) {
    return (
      <div className="space-y-2">
        {view.lastRun ? <LastRun run={view.lastRun} /> : null}
        <p className="text-muted-foreground">Não há outro modelo de vetores disponível.</p>
      </div>
    );
  }

  return (
    <div className="space-y-2">
      {view.lastRun ? <LastRun run={view.lastRun} /> : null}
      <Button variant="outline" disabled={view.availableAt !== null} onClick={() => setOpen(true)}>
        Trocar modelo
      </Button>
      {view.availableAt ? (
        <p className="text-muted-foreground">
          Uma troca a cada 24 horas: a próxima a partir de{" "}
          {dateTime.format(new Date(view.availableAt))}.
        </p>
      ) : null}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Trocar o modelo de vetores?</DialogTitle>
            <DialogDescription>
              Todos os trechos são preparados de novo, e o texto deles vai ao provedor do modelo
              novo. A base continua respondendo com o modelo atual até terminar. Só é possível uma
              troca a cada 24 horas, mesmo que você cancele.
            </DialogDescription>
          </DialogHeader>
          <Field
            label="Modelo novo"
            hint={`${number.format(view.chunks)} trechos, cerca de ${number.format(view.tokens)} tokens; ${cost(option.costUsd)}.`}
          >
            {(id) => (
              <select
                id={id}
                className={SELECT_CLASS}
                value={option.ref}
                onChange={(event) => setPicked(event.target.value)}
              >
                {view.options.map((item) => (
                  <option key={item.ref} value={item.ref}>
                    {item.label}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>
              Cancelar
            </Button>
            <Button
              disabled={start.isPending}
              onClick={() => {
                start
                  .mutateAsync({
                    path: `/bases/${baseId}/reindex`,
                    method: "POST",
                    body: { modelRef: option.ref },
                  })
                  .then(() => setOpen(false))
                  .catch(() => undefined);
              }}
            >
              Trocar modelo
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** O modelo de vetores da base e a troca dele (iniciar, acompanhar, cancelar). */
export function ReindexCard({ baseId }: { baseId: string }) {
  const reindex = useReindex(baseId);
  const view = reindex.data;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Modelo de vetores</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <QueryState {...reindex}>
          {view ? (
            <>
              <p>
                Modelo atual: <strong>{view.currentModel.label}</strong>
              </p>
              {view.status === "reindexing" ? (
                <Running baseId={baseId} view={view} />
              ) : (
                <Choose baseId={baseId} view={view} />
              )}
            </>
          ) : null}
        </QueryState>
      </CardContent>
    </Card>
  );
}
