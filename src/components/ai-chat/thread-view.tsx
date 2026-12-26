import { type ReactNode, useLayoutEffect, useRef } from "react";
import { Link } from "react-router";
import { Markdown } from "@/components/ai/markdown";
import { Message } from "@/components/ai/message";
import { ToolCard } from "@/components/ai/tool-card";
import { MessageFiles } from "@/components/ai-chat/attachments";
import { ASSISTANT_NAME, errorLabels, labels, retryable } from "@/components/ai-chat/labels";
import { DecisionCard } from "@/components/ai-chat/decision-card";
import { StatusLine } from "@/components/ai-chat/status-line";
import type { AiChatSession, ViewMessage } from "@/components/ai-chat/use-ai-chat";
import { Button } from "@/components/ui/button";

/** Parou nas consultas, sem texto depois delas: sem este aviso, a resposta pareceria incompleta. */
const endedOnTool = ({ role, status, blocks }: ViewMessage) =>
  role === "assistant" && status === "complete" && blocks.at(-1)?.type === "tool";

/** Os documentos lidos na resposta. O nome é texto puro; o endereço é interno e montado aqui. */
export function Sources({ sources }: Pick<ViewMessage, "sources">) {
  if (sources.length === 0) return null;

  return (
    <section aria-label={labels.sources} className="text-xs text-muted-foreground">
      <h3 className="font-medium">{labels.sources}</h3>
      <ul>
        {sources.map(({ href, title, numbers, pages }) => (
          <li key={href} className="break-words">
            {numbers.map((number) => `[${number}] `).join("")}
            <Link to={href} className="inline-block py-1 text-primary underline underline-offset-2">
              {title}
            </Link>
            {pages.length > 0 ? `, ${labels.sourcePages(pages)}` : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

function footerOf(message: ViewMessage, errorText: string | null) {
  return (
    <p className="text-xs text-muted-foreground empty:hidden">
      {[
        message.status === "stopped" ? labels.stopped : null,
        endedOnTool(message) ? labels.noAnswer : null,
        errorText,
        message.fallback && message.modelLabel ? labels.fallback(message.modelLabel) : message.modelLabel,
      ]
        .filter(Boolean)
        .join(" · ")}
    </p>
  );
}

function ErrorLine({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-2 text-destructive">
      <span>{text}</span>
      {onRetry ? (
        <Button variant="outline" size="sm" onClick={onRetry}>
          {labels.retry}
        </Button>
      ) : null}
    </div>
  );
}

function Thinking() {
  return (
    <div className="text-muted-foreground" aria-hidden>
      <span className="hidden motion-reduce:inline">{labels.thinking}</span>
      <span className="flex gap-1 py-2 motion-reduce:hidden">
        {[0, 150, 300].map((delay) => (
          <span key={delay} className="size-2 animate-bounce rounded-full bg-muted-foreground" style={{ animationDelay: `${delay}ms` }} />
        ))}
      </span>
    </div>
  );
}

/** A lista de mensagens. Acompanha o fim só enquanto a pessoa está no fim. */
export function ThreadView({
  chat,
  canSend,
  canConfirm,
  empty,
}: {
  chat: AiChatSession;
  canSend: boolean;
  /** A conversa ainda aceita alteração: ativa, e a organização fora de somente leitura. */
  canConfirm: boolean;
  empty: ReactNode;
}) {
  const { messages, busy, failure } = chat;
  const box = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const last = messages.at(-1);
  const questions = messages.filter((message) => message.role === "user");
  const question = questions.at(-1);
  // Mensagem própria sempre leva ao fim.
  const questionCount = questions.length;

  // biome-ignore lint/correctness/useExhaustiveDependencies: a pergunta nova é o gatilho
  useLayoutEffect(() => {
    pinned.current = true;
  }, [questionCount]);
  useLayoutEffect(() => {
    const element = box.current;
    if (element && pinned.current) element.scrollTop = element.scrollHeight;
  });

  // Depois de uma decisão, repetir a pergunta pediria de novo o que pode já estar feito.
  const decided = last?.blocks.some((block) => block.type === "decision") ?? false;
  const retry =
    canSend && chat.ready && !decided && question?.text
      ? () => chat.send(question.text, question.files)
      : undefined;
  const savedError = !busy && last?.status === "error" ? (last.errorCode ?? "AI_ERROR") : null;
  const lastBlock = last?.role === "assistant" ? last.blocks.at(-1) : undefined;
  // Depois de uma consulta concluída, ou de uma decisão, o modelo volta a pensar.
  const thinking =
    busy &&
    (!lastBlock ||
      lastBlock.type === "decision" ||
      (lastBlock.type === "tool" && lastBlock.card.state !== "running"));
  const asking =
    !busy && lastBlock?.type === "decision" && lastBlock.card.state === "pending";

  return (
    <div
      ref={box}
      onScroll={({ currentTarget: element }) => {
        pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 40;
      }}
      className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
    >
      {chat.hasOlder ? (
        <div className="mb-4 flex justify-center">
          <Button
            variant="ghost"
            size="sm"
            disabled={chat.loadingOlder}
            onClick={() => {
              pinned.current = false;
              chat.loadOlder();
            }}
          >
            {labels.loadOlder}
          </Button>
        </div>
      ) : null}

      {messages.length === 0 && !busy && !chat.loading ? empty : null}
      {chat.loading ? <p className="text-muted-foreground">{labels.loading}</p> : null}

      {/* Calado durante o streaming: quem anuncia é a `StatusLine`. */}
      <div role="log" aria-live={busy ? "off" : "polite"} aria-busy={busy} className="space-y-4">
        {messages.map((message) => (
          <Message
            key={message.id}
            role={message.role}
            author={message.role === "user" ? labels.you : ASSISTANT_NAME}
            attachments={
              message.files.length > 0 ? (
                <MessageFiles threadId={chat.id} files={message.files} />
              ) : null
            }
            footer={footerOf(
              message,
              message.status === "error" && message !== last
                ? (errorLabels[message.errorCode ?? "AI_ERROR"] ?? errorLabels.AI_ERROR ?? null)
                : null,
            )}
          >
            {message.role === "user"
              ? message.text
              : message.blocks.map((block) =>
                  block.type === "text" ? (
                    <Markdown key={block.key} text={block.text} />
                  ) : block.type === "decision" ? (
                    <DecisionCard
                      key={block.key}
                      {...block.card}
                      active={message === last && chat.ready}
                      busy={message === last && !chat.ready}
                      canConfirm={canConfirm}
                      onDecide={chat.decide}
                    />
                  ) : (
                    <ToolCard key={block.key} {...block.card} />
                  ),
                )}
            {/* Só com a resposta pronta: antes, a lista cresceria no meio do texto. */}
            {message.role === "assistant" && !(busy && message === last) ? (
              <Sources sources={message.sources} />
            ) : null}
          </Message>
        ))}
      </div>

      <div className="mt-4 space-y-2 empty:hidden">
        {thinking ? <Thinking /> : null}
        {/* Turno sem stream aqui (tela reaberta): o texto chega por consulta. */}
        {chat.remote && !thinking ? <p className="text-muted-foreground">{labels.responding}…</p> : null}
        {savedError ? (
          <ErrorLine
            text={errorLabels[savedError] ?? errorLabels.AI_ERROR ?? ""}
            onRetry={retryable.has(savedError) ? retry : undefined}
          />
        ) : failure && !busy ? (
          // Sem "tentar de novo": a mensagem não gravada voltou à caixa de texto.
          <ErrorLine text={(failure.code && errorLabels[failure.code]) || failure.message} />
        ) : null}
      </div>

      <p aria-live="assertive" className="sr-only">
        {asking ? labels.decisionAsk : ""}
      </p>
      <StatusLine busy={busy} answer={last?.role === "assistant" ? last.text : ""} />
    </div>
  );
}
