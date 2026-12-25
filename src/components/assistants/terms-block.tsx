import type { AssistantTerms } from "@/lib/schemas/assistants";

/** O termo, com o texto que o servidor mandou. `accepted` indefinido: já aceito, sem caixa. */
export function TermsBlock({
  terms,
  open,
  accepted,
  onAccept,
}: {
  terms: AssistantTerms;
  open: boolean;
  accepted?: boolean;
  onAccept: (accepted: boolean) => void;
}) {
  return (
    <div className="space-y-2">
      <details open={open}>
        <summary className="cursor-pointer font-medium">{terms.title}</summary>
        <div className="mt-2 space-y-2 text-muted-foreground">
          {terms.paragraphs.map((paragraph) => (
            <p key={paragraph}>{paragraph}</p>
          ))}
        </div>
      </details>
      {accepted === undefined ? null : (
        <label className="flex cursor-pointer items-start gap-2">
          <input
            type="checkbox"
            className="mt-1"
            checked={accepted}
            onChange={(event) => onAccept(event.target.checked)}
          />
          Li e aceito o termo
        </label>
      )}
    </div>
  );
}
