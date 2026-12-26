import { Check, ChevronRight, LoaderCircle, TriangleAlert } from "lucide-react";
import { memo } from "react";

export type ToolCardProps = {
  state: "running" | "done" | "failed";
  /** O que está sendo feito, já em português. */
  title: string;
  /** O que foi pedido, campo a campo. */
  details: Array<{ label: string; value: string }>;
  /** O texto do botão que abre o que foi pedido. */
  detailsLabel: string;
  /** Por que não deu, em texto para a pessoa. */
  note?: string;
};

const ICONS = { running: LoaderCircle, done: Check, failed: TriangleAlert };

/**
 * Uma ferramenta usada na resposta. Tudo aqui é **texto puro**: os argumentos foram escritos pelo modelo,
 * que pode ter lido texto de terceiros. O resultado nunca é mostrado.
 */
export const ToolCard = memo(function ToolCard({
  state,
  title,
  details,
  detailsLabel,
  note,
}: ToolCardProps) {
  const Icon = ICONS[state];
  const head = (
    <>
      <Icon
        aria-hidden
        className={`size-4 shrink-0 ${state === "running" ? "animate-spin motion-reduce:animate-none" : ""} ${state === "failed" ? "text-destructive" : ""}`}
      />
      <span className="min-w-0 break-words">{title}</span>
    </>
  );

  return (
    <div className="rounded-lg border border-border px-3 text-muted-foreground">
      {details.length > 0 ? (
        <details className="group">
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 md:min-h-9 [&::-webkit-details-marker]:hidden">
            {head}
            <span className="sr-only">{detailsLabel}</span>
            <ChevronRight aria-hidden className="ml-auto size-4 shrink-0 group-open:rotate-90" />
          </summary>
          <dl className="space-y-1 pb-2 pl-6 text-xs">
            {details.map(({ label, value }) => (
              <div key={label} className="flex flex-wrap gap-x-1">
                <dt>{label}:</dt>
                <dd className="min-w-0 break-words text-foreground">{value}</dd>
              </div>
            ))}
          </dl>
        </details>
      ) : (
        <p className="flex min-h-11 items-center gap-2 md:min-h-9">{head}</p>
      )}
      {note ? <p className="pb-2 pl-6 text-xs">{note}</p> : null}
    </div>
  );
});
