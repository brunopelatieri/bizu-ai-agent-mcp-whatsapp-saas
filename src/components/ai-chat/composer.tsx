import { ArrowUp, Square } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId } from "react";
import { labels } from "@/components/ai-chat/labels";
import { setDraft, useAiChatStore } from "@/components/ai-chat/store";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";

/** Parte do teto a partir da qual o contador aparece. */
const COUNTER_FROM = 0.8;

export function Composer({
  id,
  busy,
  ready,
  maxChars,
  closed,
  inputRef,
  modelSlot,
  onSend,
  onStop,
  onEscape,
}: {
  /** Conversa dona do rascunho. */
  id: string;
  busy: boolean;
  ready: boolean;
  maxChars: number;
  /** Motivo de não dar para escrever. */
  closed: ReactNode;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  modelSlot: ReactNode;
  onSend: (text: string) => void;
  onStop: () => void;
  /** Só na página: no painel, o Esc é do `Sheet`. */
  onEscape?: () => void;
}) {
  const text = useAiChatStore((state) => state.drafts[id] ?? "");
  const fieldId = useId();
  const tooLong = text.length > maxChars;
  const canSend = ready && !closed && !tooLong && text.trim().length > 0;

  // O painel monta a caixa depois de aberto (pacote e configuração ainda carregando).
  useEffect(() => inputRef.current?.focus(), [inputRef]);

  function send() {
    if (canSend) onSend(text.trim());
  }

  return (
    <div className="shrink-0 space-y-1.5 border-t border-border px-4 py-3">
      {closed ? <div className="text-muted-foreground">{closed}</div> : null}

      <div className="flex items-end gap-2">
        <label htmlFor={fieldId} className="sr-only">
          {labels.composerLabel}
        </label>
        <Textarea
          id={fieldId}
          ref={inputRef}
          rows={1}
          value={text}
          disabled={Boolean(closed)}
          placeholder={labels.placeholder}
          className="max-h-[calc(8lh+1rem)] min-h-11 resize-none"
          onChange={(event) => setDraft(id, event.target.value)}
          onKeyDown={(event) => {
            // Composição de IME (acento, japonês): o Enter confirma o caractere, não envia.
            if (event.nativeEvent.isComposing || event.keyCode === 229) return;
            if (event.key === "Escape" && busy && onEscape) {
              event.preventDefault();
              onEscape();
              return;
            }
            if (event.key !== "Enter" || event.shiftKey) return;
            // No celular o Enter quebra a linha; o envio é pelo botão.
            if (window.matchMedia("(pointer: coarse)").matches) return;
            event.preventDefault();
            send();
          }}
        />
        {busy ? (
          <Button variant="outline" className="size-11 md:size-9" aria-label={labels.stop} onClick={onStop}>
            <Square aria-hidden />
          </Button>
        ) : (
          <Button className="size-11 md:size-9" aria-label={labels.send} disabled={!canSend} onClick={send}>
            <ArrowUp aria-hidden />
          </Button>
        )}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        {modelSlot}
        {text.length >= maxChars * COUNTER_FROM ? (
          <span className={tooLong ? "text-destructive" : undefined}>{labels.counter(text.length, maxChars)}</span>
        ) : null}
      </div>
      <p className="text-center text-xs text-muted-foreground">{labels.disclaimer}</p>
    </div>
  );
}
