import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { labels } from "@/components/ai-chat/labels";
import { aiKeys } from "@/components/ai-chat/queries";
import { Button } from "@/components/ui/button";
import { apiFetch } from "@/lib/api/client";
import type { AiChatConfig } from "@/lib/schemas/ai-chat";
import { useAuth } from "@/providers/auth-provider";

/** O aviso de uso de IA, na primeira conversa de cada pessoa. */
export function NoticeGate({ notice }: { notice: AiChatConfig["notice"] }) {
  const queryClient = useQueryClient();
  const tenantId = useAuth().tenant?.id ?? "";
  // Aviso mudou no meio (409): reler traz a versão nova.
  const reload = () => queryClient.invalidateQueries({ queryKey: aiKeys.config(tenantId) });
  const accept = useMutation({
    mutationFn: () =>
      apiFetch("/api/ai/notice", { method: "POST", body: JSON.stringify({ version: notice.version }) }),
    onSuccess: reload,
    onError: (error) => {
      toast.error(error.message);
      void reload();
    },
  });

  return (
    <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
      <h2 className="text-base font-semibold text-foreground">{notice.title}</h2>
      {notice.paragraphs.map((paragraph) => (
        <p key={paragraph} className="text-muted-foreground">
          {paragraph}
        </p>
      ))}
      <Button disabled={accept.isPending} onClick={() => accept.mutate()}>
        {labels.accept}
      </Button>
    </div>
  );
}
