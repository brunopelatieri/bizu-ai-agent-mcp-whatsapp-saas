import { useState } from "react";
import { useAgentMutation } from "@/components/agents/agents-api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ExampleForm } from "./example-form";

/** "Virar exemplo": a pessoa edita o pedido e a resposta, e o exemplo nasce rascunho. */
export function PromoteRun({
  runId,
  input,
  output,
  fromRecord = false,
}: {
  runId: string;
  input: string;
  output: string;
  fromRecord?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const promote = useAgentMutation<{ id: string }>({
    success: "Exemplo salvo como rascunho. Aprove na aba Exemplos do agente.",
  });

  return (
    <>
      <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
        Virar exemplo
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Virar exemplo</DialogTitle>
            <DialogDescription>
              {fromRecord
                ? "O texto desta execução pode ter dado de cliente. Depois de aprovado, o exemplo vai ao provedor de IA em toda execução deste agente: troque o que for de uma pessoa."
                : "Ajuste a resposta até ela ficar como o agente deveria responder."}
            </DialogDescription>
          </DialogHeader>
          <ExampleForm
            initial={{ input, output }}
            pending={promote.isPending}
            submitLabel="Salvar como rascunho"
            onCancel={() => setOpen(false)}
            onSubmit={(body) =>
              promote.mutate(
                {
                  path: `/api/agents/runs/${runId}/promote`,
                  method: "POST",
                  body: { as: "example", ...body },
                },
                { onSuccess: () => setOpen(false) },
              )
            }
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
