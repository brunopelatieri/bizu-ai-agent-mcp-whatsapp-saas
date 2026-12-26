import { useId, useState } from "react";
import { toast } from "sonner";
import { useAgentMutation } from "@/components/agents/agents-api";
import { Label } from "@/components/ui/label";
import { AGENT_EXAMPLE_LIMITS } from "@/lib/agents/limits";
import { IMPORT_REFUSAL_LABELS, type ImportResult } from "@/lib/schemas/agent-tuning";

/** O arquivo é lido no navegador e vai como texto; o servidor confere linha por linha. */
export function ImportExamples({ agentId, disabled }: { agentId: string; disabled: boolean }) {
  const id = useId();
  const [result, setResult] = useState<ImportResult | null>(null);
  const send = useAgentMutation<ImportResult>();

  async function read(file: File) {
    setResult(null);
    if (file.size > 1_500_000) {
      toast.error("O arquivo é grande demais.");
      return;
    }
    const content = await file.text();
    send.mutate(
      { path: `/api/agents/${agentId}/examples/import`, method: "POST", body: { content } },
      { onSuccess: setResult },
    );
  }

  return (
    <div className="space-y-2 text-sm">
      <Label htmlFor={id}>Importar arquivo JSONL</Label>
      <p id={`${id}-help`} className="text-muted-foreground">
        Até {AGENT_EXAMPLE_LIMITS.importLines} linhas, uma por exemplo, no formato{" "}
        <code className="break-all">{'{"input": "pedido", "output": "resposta"}'}</code>. Entram como
        rascunho.
      </p>
      <input
        id={id}
        type="file"
        accept=".jsonl,.ndjson,.txt"
        aria-describedby={`${id}-help`}
        disabled={disabled || send.isPending}
        className="block w-full text-sm file:mr-3 file:rounded-md file:border file:border-border file:bg-background file:px-3 file:py-1.5 file:text-foreground disabled:opacity-50"
        onChange={(event) => {
          const file = event.target.files?.[0];
          // Limpa o campo para o mesmo arquivo poder ser escolhido de novo.
          event.target.value = "";
          if (file) void read(file);
        }}
      />
      {result ? (
        <div role="status">
          <p>
            {result.imported} {result.imported === 1 ? "exemplo importado" : "exemplos importados"}
            {result.refused.length > 0 ? `, ${result.refused.length} recusados:` : "."}
          </p>
          {result.refused.length > 0 ? (
            <ul className="list-disc pl-5 text-destructive">
              {result.refused.slice(0, 20).map(({ line, reason }) => (
                <li key={line}>
                  Linha {line}: {IMPORT_REFUSAL_LABELS[reason]}.
                </li>
              ))}
              {result.refused.length > 20 ? <li>E outras {result.refused.length - 20}.</li> : null}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
