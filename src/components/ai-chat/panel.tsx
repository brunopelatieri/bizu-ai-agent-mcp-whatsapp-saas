import { List, Maximize2, Plus, X } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { useChatArea } from "@/components/ai-chat/area";
import { Conversation } from "@/components/ai-chat/conversation";
import { ASSISTANT_NAME, labels } from "@/components/ai-chat/labels";
import { LAUNCHER_ID } from "@/components/ai-chat/launcher";
import { setPanelOpen, showThread, useAiChatStore } from "@/components/ai-chat/store";
import { ThreadList } from "@/components/ai-chat/thread-list";
import { useAiChat } from "@/components/ai-chat/use-ai-chat";
import { Button } from "@/components/ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";

const ICON = "size-11 md:size-8";

export default function AiPanel() {
  const { page } = useChatArea();
  const open = useAiChatStore((state) => state.open);
  const threadId = useAiChatStore((state) => state.threadId);
  const chat = useAiChat(threadId, showThread);
  const [listing, setListing] = useState(false);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  function select(id: string | null) {
    showThread(id);
    setListing(false);
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next, details) => {
        // Com resposta em curso, o Esc a para; o segundo fecha o painel.
        if (!next && details.reason === "escape-key" && chat.busy) {
          details.cancel();
          chat.stop();
          return;
        }
        setPanelOpen(next);
      }}
    >
      <SheetContent
        side="right"
        showCloseButton={false}
        initialFocus={inputRef}
        finalFocus={() => document.getElementById(LAUNCHER_ID)}
        className="gap-0 motion-reduce:transition-none data-[side=right]:w-full data-[side=right]:sm:max-w-full data-[side=right]:md:w-[420px] data-[side=right]:md:max-w-[420px]"
      >
        <SheetHeader className="flex-row items-center justify-between gap-2 border-b border-border p-2 pl-4">
          <SheetTitle className="min-w-0 truncate">{chat.thread?.title || ASSISTANT_NAME}</SheetTitle>
          <SheetDescription className="sr-only">{labels.panelDescription}</SheetDescription>
          <div className="flex shrink-0">
            <Button variant="ghost" className={ICON} aria-label={labels.conversations} aria-pressed={listing} onClick={() => setListing((value) => !value)}>
              <List aria-hidden />
            </Button>
            <Button variant="ghost" className={ICON} aria-label={labels.newThread} onClick={() => select(null)}>
              <Plus aria-hidden />
            </Button>
            <Button
              variant="ghost"
              className={ICON}
              aria-label={labels.openPage}
              nativeButton={false}
              render={<Link to={threadId ? `${page}/${threadId}` : page} />}
              onClick={() => setPanelOpen(false)}
            >
              <Maximize2 aria-hidden />
            </Button>
            <Button variant="ghost" className={ICON} aria-label={labels.close} onClick={() => setPanelOpen(false)}>
              <X aria-hidden />
            </Button>
          </div>
        </SheetHeader>

        {listing ? (
          <ThreadList selectedId={threadId} onSelect={select} onNew={() => select(null)} onDeleted={() => {}} />
        ) : (
          <Conversation key={chat.id} chat={chat} inputRef={inputRef} />
        )}
      </SheetContent>
    </Sheet>
  );
}
