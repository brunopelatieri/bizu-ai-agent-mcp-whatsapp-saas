import { memo, type ReactNode } from "react";
import { Markdown } from "@/components/ai/markdown";

type MessageProps = {
  role: "user" | "assistant";
  text: string;
  /** Nome de quem falou, só para o leitor de tela. */
  author: string;
  /** Os arquivos que a pessoa mandou junto, acima do texto dela. */
  attachments?: ReactNode;
  /** Marcas da resposta: interrompida, modelo, erro. */
  footer?: ReactNode;
};

/** O texto da pessoa é texto puro; só o do assistente passa pelo markdown. */
export const Message = memo(function Message({
  role,
  text,
  author,
  attachments,
  footer,
}: MessageProps) {
  const mine = role === "user";

  return (
    <div className={mine ? "flex justify-end" : "max-w-[72ch]"}>
      <span className="sr-only">{author}: </span>
      {mine ? (
        <div className="flex max-w-[85%] flex-col items-end gap-1">
          {attachments}
          <p className="max-w-full whitespace-pre-wrap break-words rounded-2xl bg-muted px-4 py-2">{text}</p>
        </div>
      ) : (
        <div className="min-w-0 space-y-1">
          {text ? <Markdown text={text} /> : null}
          {footer}
        </div>
      )}
    </div>
  );
});
