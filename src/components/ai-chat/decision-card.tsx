import { Check, CircleHelp, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { labels } from "@/components/ai-chat/labels";
import type { DecisionView } from "@/components/ai-chat/tool-parts";
import { Button } from "@/components/ui/button";

const ICONS = {
  pending: CircleHelp,
  executed: Check,
  refused: X,
  expired: TriangleAlert,
  failed: TriangleAlert,
  unknown: TriangleAlert,
};

/** O prazo passou, com a tela aberta ou não. O servidor confere de novo no clique. */
function useExpired(expiresAt: number | null) {
  const [expired, setExpired] = useState(() => expiresAt !== null && expiresAt <= Date.now());
  useEffect(() => {
    if (expiresAt === null) return;
    const timer = setTimeout(() => setExpired(true), Math.max(0, expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [expiresAt]);
  return expired;
}

/**
 * O pedido de alteração e o desfecho dele. **Texto puro**, nunca markdown: o resumo traz nome e texto de
 * terceiros, e o modelo escolheu os argumentos. Os botões só existem na última mensagem.
 */
export function DecisionCard({
  id,
  title,
  lines,
  state,
  note,
  link,
  expiresAt,
  active,
  busy,
  canConfirm,
  onDecide,
}: DecisionView & {
  active: boolean;
  /** A conversa está tomada: uma resposta terminando, ou um clique dado em outra aba. */
  busy: boolean;
  canConfirm: boolean;
  onDecide: (id: string, action: "confirm" | "refuse") => Promise<void>;
}) {
  const [running, setRunning] = useState(false);
  const clicked = useRef(false);
  const outcome = useRef<HTMLParagraphElement>(null);
  const expired = useExpired(expiresAt);
  const pending = state === "pending";
  const Icon = ICONS[state];

  // O botão clicado some: o foco vai para o que aconteceu.
  useEffect(() => {
    if (pending || !clicked.current) return;
    clicked.current = false;
    outcome.current?.focus();
  }, [pending]);

  async function decide(action: "confirm" | "refuse") {
    clicked.current = true;
    setRunning(true);
    try {
      await onDecide(id, action);
    } finally {
      setRunning(false);
    }
  }

  const idle = expired ? labels.decisionExpired : labels.decisionIdle;
  const waiting = busy ? labels.decisionBusy : active && !expired ? null : idle;
  const text = running ? labels.decisionRunning : (note ?? waiting);

  return (
    <section
      aria-label={pending ? labels.decisionAsk : title}
      className="space-y-2 rounded-lg border border-border bg-card px-3 py-3 text-card-foreground"
    >
      <p className="flex items-start gap-2 font-medium">
        <Icon
          aria-hidden
          className={`mt-0.5 size-4 shrink-0 ${state === "failed" || state === "unknown" ? "text-destructive" : ""}`}
        />
        <span className="min-w-0 break-words">{title}</span>
      </p>
      {lines.length > 0 ? (
        <ul className="space-y-1 pl-6">
          {/* O resumo não muda depois de criado, e duas linhas podem ser iguais. */}
          {lines.map((line, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lista fixa
            <li key={index} className="break-words">
              {line}
            </li>
          ))}
        </ul>
      ) : null}
      {pending && lines.length > 0 ? (
        <p className="pl-6 text-xs text-muted-foreground">{labels.decisionQuoted}</p>
      ) : null}

      {text ? (
        <p ref={outcome} tabIndex={-1} className="pl-6 text-muted-foreground outline-none">
          {text}{" "}
          {link ? (
            <Link to={link.href} className="text-primary underline underline-offset-2">
              {link.label}
            </Link>
          ) : null}
        </p>
      ) : null}

      {pending && active && !running && !expired ? (
        <div className="flex flex-wrap gap-2 pl-6">
          <Button
            type="button"
            className="min-h-11"
            disabled={!canConfirm}
            onClick={() => void decide("confirm")}
          >
            {labels.confirm}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            onClick={() => void decide("refuse")}
          >
            {labels.refuse}
          </Button>
        </div>
      ) : null}
    </section>
  );
}
