import { memo, type ReactNode } from "react";

type MessageProps = {
  role: "user" | "assistant";
  /** O texto da pessoa, ou os blocos da resposta (texto e ferramentas). */
  children: ReactNode;
  /** Nome de quem falou, só para o leitor de tela. */
  author: string;
  /** Os arquivos que a pessoa mandou junto, acima do texto dela. */
  attachments?: ReactNode;
  /** Marcas da resposta: interrompida, modelo, erro. */
  footer?: ReactNode;
};

/** O texto da pessoa é texto puro; só o do assistente passa pelo markdown, e quem o passa é quem chama. */
export const Message = memo(function Message({
  role,
  children,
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
          <p className="max-w-full whitespace-pre-wrap break-words rounded-2xl bg-muted px-4 py-2">{children}</p>
        </div>
      ) : (
        <div className="min-w-0 space-y-1">
          {children}
          {footer}
        </div>
      )}
    </div>
  );
});
