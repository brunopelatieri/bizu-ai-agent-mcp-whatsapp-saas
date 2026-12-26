import { Sparkles } from "lucide-react";
import { useChatInfo } from "@/components/ai-chat/area";
import { labels, SHORTCUT_KEY } from "@/components/ai-chat/labels";
import { togglePanel, useAiChatStore } from "@/components/ai-chat/store";
import { Button } from "@/components/ui/button";

export const LAUNCHER_ID = "ai-chat-launcher";

/** O botão da barra superior. Só existe para quem pode conversar. */
export function AiChatLauncher() {
  const enabled = useChatInfo()?.enabled;
  const open = useAiChatStore((state) => state.open);
  if (!enabled) return null;

  return (
    <Button
      id={LAUNCHER_ID}
      variant="ghost"
      size="icon"
      className="size-11 md:size-8"
      aria-label={labels.open}
      title={labels.open}
      aria-expanded={open}
      aria-keyshortcuts={`Control+${SHORTCUT_KEY} Meta+${SHORTCUT_KEY}`}
      onClick={togglePanel}
    >
      <Sparkles className="size-4" aria-hidden />
    </Button>
  );
}
