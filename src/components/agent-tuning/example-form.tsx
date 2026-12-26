import { type FormEvent, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AGENT_EXAMPLE_TEXT } from "@/lib/constants/agent-examples";
import { findPersonalData, type PersonalDataKind } from "@/lib/privacy/patterns";
import { type ExampleBody, PERSONAL_DATA_LABELS } from "@/lib/schemas/agent-tuning";
import { cn } from "@/lib/utils";

/** Os sinais da varredura. É detecção por padrão: sem sinal não quer dizer sem dado pessoal. */
export function PersonalDataWarning({ kinds }: { kinds: readonly PersonalDataKind[] }) {
  if (kinds.length === 0) return null;

  return (
    <p className="text-sm text-destructive">
      Sinais de dado pessoal: {kinds.map((kind) => PERSONAL_DATA_LABELS[kind]).join(", ")}. Confira o
      texto antes de aprovar.
    </p>
  );
}

function Field({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const id = useId();
  const length = value.trim().length;

  return (
    <div className="space-y-1">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        rows={4}
        className="max-h-60"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
      {/* Sem `maxLength`: um texto que veio grande de uma execução é a pessoa que corta. */}
      <p
        className={cn(
          "text-right text-xs",
          length > AGENT_EXAMPLE_TEXT ? "text-destructive" : "text-muted-foreground",
        )}
      >
        {length.toLocaleString("pt-BR")} de {AGENT_EXAMPLE_TEXT.toLocaleString("pt-BR")}
      </p>
    </div>
  );
}

export function ExampleForm({
  initial,
  pending,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: ExampleBody;
  pending: boolean;
  submitLabel: string;
  onSubmit: (body: ExampleBody) => void;
  onCancel: () => void;
}) {
  const [input, setInput] = useState(initial?.input ?? "");
  const [output, setOutput] = useState(initial?.output ?? "");
  const fits = (value: string) => {
    const length = value.trim().length;
    return length > 0 && length <= AGENT_EXAMPLE_TEXT;
  };
  const signals = [...new Set(findPersonalData(`${input}\n${output}`).map(({ kind }) => kind))];

  function submit(event: FormEvent) {
    event.preventDefault();
    if (fits(input) && fits(output)) onSubmit({ input: input.trim(), output: output.trim() });
  }

  return (
    <form className="space-y-3" onSubmit={submit}>
      <Field label="Pedido" value={input} onChange={setInput} />
      <Field label="Resposta ideal" value={output} onChange={setOutput} />
      <PersonalDataWarning kinds={signals} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || !fits(input) || !fits(output)}>
          {submitLabel}
        </Button>
        <Button type="button" variant="outline" onClick={onCancel}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}
