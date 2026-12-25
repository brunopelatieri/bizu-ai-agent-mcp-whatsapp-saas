import { memo, type ReactNode } from "react";
import { Markdown } from "@/components/ai/markdown";

type MessageProps = {
  role: "user" | "assistant";
  text: string;
  /** Nome de quem falou, só para o leitor de tela. */
  author: string;
  /** Marcas da resposta: interrompida, modelo, erro. */
  footer?: ReactNode;
};

/** O texto da pessoa é texto puro; só o do assistente passa pelo markdown. */
export const Message = memo(function Message({ role, text, author, footer }: MessageProps) {
  const mine = role === "user";

  return (
    <div className={mine ? "flex justify-end" : "max-w-[72ch]"}>
      <span className="sr-only">{author}: </span>
      {mine ? (
        <p className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl bg-muted px-4 py-2">{text}</p>
      ) : (
        <div className="min-w-0 space-y-1">
          {text ? <Markdown text={text} /> : null}
          {footer}
        </div>
      )}
    </div>
  );
});
