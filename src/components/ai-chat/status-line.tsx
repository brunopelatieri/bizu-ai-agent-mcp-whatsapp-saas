import { useEffect, useRef, useState } from "react";
import { labels } from "@/components/ai-chat/labels";

/** Para o leitor de tela: avisa o começo e lê a resposta inteira no fim, nunca pedaço por pedaço. */
export function StatusLine({ busy, answer }: { busy: boolean; answer: string }) {
  const [text, setText] = useState("");
  const wasBusy = useRef(false);

  useEffect(() => {
    if (busy) setText(labels.responding);
    else if (wasBusy.current) setText(answer);
    wasBusy.current = busy;
  }, [busy, answer]);

  return (
    <p role="status" className="sr-only">
      {text}
    </p>
  );
}
