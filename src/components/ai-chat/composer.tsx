import { ArrowUp, Square } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useId } from "react";
import { addFiles, AttachButton, DraftFiles } from "@/components/ai-chat/attachments";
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
  accepted: types,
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
  /** Tipos de arquivo que o modelo desta conversa recebe. `null`: aqui não se anexa (o `/admin`). */
  accepted: string[] | null;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  modelSlot: ReactNode;
  onSend: (text: string) => void;
  onStop: () => void;
  /** Só na página: no painel, o Esc é do `Sheet`. */
  onEscape?: () => void;
}) {
  const text = useAiChatStore((state) => state.drafts[id] ?? "");
  const files = useAiChatStore((state) => state.files[id]);
  const fieldId = useId();
  const accepted = types ?? [];
  const tooLong = text.length > maxChars;
  // Arquivo subindo, recusado ou que o modelo atual não recebe segura o envio.
  const filesReady = (files ?? []).every((file) => file.attachment && accepted.includes(file.mime));
  const canSend = ready && !closed && !tooLong && filesReady && text.trim().length > 0;

  function attach(list: FileList) {
    if (!closed && types) addFiles(id, list, accepted);
  }

  // O painel monta a caixa depois de aberto (pacote e configuração ainda carregando).
  useEffect(() => inputRef.current?.focus(), [inputRef]);

  function send() {
    if (canSend) onSend(text.trim());
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: soltar arquivo é atalho do botão de anexar
    <div
      className="shrink-0 space-y-1.5 border-t border-border px-4 py-3"
      onDragOver={(event) => {
        // Sem isto o navegador abre o arquivo solto, e a conversa some.
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        attach(event.dataTransfer.files);
      }}
    >
      {closed ? <div className="text-muted-foreground">{closed}</div> : null}
      <DraftFiles id={id} accepted={accepted} />

      <div className="flex items-end gap-2">
        {types ? <AttachButton id={id} accepted={types} disabled={Boolean(closed)} /> : null}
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
          onPaste={(event) => {
            const { files: pasted, types: kinds } = event.clipboardData;
            // Word e Excel põem também uma imagem na área de transferência: ali, o que vale é o texto.
            if (pasted.length === 0 || kinds.includes("text/plain")) return;
            event.preventDefault();
            attach(pasted);
          }}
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
        {types?.length === 0 ? <span>{labels.attachmentUnsupported}</span> : null}
        {text.length >= maxChars * COUNTER_FROM ? (
          <span className={tooLong ? "text-destructive" : undefined}>{labels.counter(text.length, maxChars)}</span>
        ) : null}
      </div>
      <p className="text-center text-xs text-muted-foreground">{labels.disclaimer}</p>
    </div>
  );
}
