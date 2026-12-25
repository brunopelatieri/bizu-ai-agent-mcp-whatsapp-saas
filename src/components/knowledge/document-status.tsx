import { Badge } from "@/components/ui/badge";
import {
  KNOWLEDGE_ERROR_LABELS,
  KNOWLEDGE_PII_LABELS,
  KNOWLEDGE_STATUS_LABELS,
  type KnowledgeDocumentView,
} from "@/lib/schemas/knowledge";

/** Situação, motivo da falha e o aviso de dado pessoal. */
export function DocumentStatus({
  document,
  external,
}: {
  document: KnowledgeDocumentView;
  /** A base responde a clientes: sem confirmação, o documento fica de fora. */
  external: boolean;
}) {
  const flagged = document.piiFlags.length > 0;

  return (
    <div className="space-y-1 text-xs">
      <Badge variant={document.status === "failed" ? "destructive" : "secondary"}>
        {KNOWLEDGE_STATUS_LABELS[document.status]}
      </Badge>
      {document.errorCode ? (
        <p className="text-destructive">{KNOWLEDGE_ERROR_LABELS[document.errorCode]}</p>
      ) : null}
      {flagged ? (
        <p className="text-muted-foreground">
          Parece conter dado pessoal (
          {document.piiFlags.map((flag) => KNOWLEDGE_PII_LABELS[flag]).join(", ")}).
          {external && !document.piiConfirmedAt ? " Fora das respostas a clientes." : null}
          {document.piiConfirmedAt ? " Liberado por uma pessoa." : null}
        </p>
      ) : null}
    </div>
  );
}

/** Pode ser liberado: pronto, sinalizado, ainda sem confirmação, em base que responde a clientes. */
export const needsConfirmation = (document: KnowledgeDocumentView, external: boolean) =>
  external &&
  document.status === "ready" &&
  document.piiFlags.length > 0 &&
  !document.piiConfirmedAt;
