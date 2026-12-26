import { List } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useChatArea } from "@/components/ai-chat/area";
import { Conversation } from "@/components/ai-chat/conversation";
import { ASSISTANT_NAME, labels } from "@/components/ai-chat/labels";
import { showThread } from "@/components/ai-chat/store";
import { ThreadList } from "@/components/ai-chat/thread-list";
import { useAiChat } from "@/components/ai-chat/use-ai-chat";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";

/** Lista e conversa lado a lado; no celular a lista é uma gaveta. */
export default function AiPage() {
  const threadId = useParams().threadId ?? null;
  const navigate = useNavigate();
  const { page } = useChatArea();
  const chat = useAiChat(threadId, (id) => void navigate(`${page}/${id}`, { replace: true }));
  const [drawer, setDrawer] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // O painel abre na mesma conversa.
  useEffect(() => showThread(threadId), [threadId]);

  function go(path: string) {
    setDrawer(false);
    void navigate(path);
  }

  const list = (
    <ThreadList
      selectedId={threadId}
      onSelect={(id) => go(`${page}/${id}`)}
      onNew={() => go(page)}
      onDeleted={(id) => id === threadId && go(page)}
    />
  );

  return (
    <div className="flex h-full min-h-0 bg-background text-sm">
      <aside aria-label={labels.conversations} className="hidden w-[280px] shrink-0 flex-col border-r border-border md:flex">
        {list}
      </aside>

      <Sheet open={drawer} onOpenChange={setDrawer}>
        <SheetContent side="left" className="gap-0">
          <SheetHeader>
            <SheetTitle>{labels.conversations}</SheetTitle>
            <SheetDescription className="sr-only">{labels.panelDescription}</SheetDescription>
          </SheetHeader>
          {list}
        </SheetContent>
      </Sheet>

      <section aria-label={ASSISTANT_NAME} className="flex min-w-0 flex-1 flex-col">
        <div className="flex shrink-0 items-center gap-2 border-b border-border px-4 py-2">
          <Button variant="ghost" className="size-11 md:hidden" aria-label={labels.conversations} onClick={() => setDrawer(true)}>
            <List aria-hidden />
          </Button>
          <h1 className="truncate text-base font-medium text-foreground">{chat.thread?.title || ASSISTANT_NAME}</h1>
        </div>
        <div className="mx-auto flex min-h-0 w-full max-w-3xl flex-1 flex-col">
          <Conversation key={chat.id} chat={chat} inputRef={inputRef} onEscape={chat.stop} />
        </div>
      </section>
    </div>
  );
}
