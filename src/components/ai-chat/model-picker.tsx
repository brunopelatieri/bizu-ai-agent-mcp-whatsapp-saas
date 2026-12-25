import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { labels } from "@/components/ai-chat/labels";
import { aiKeys } from "@/components/ai-chat/queries";
import { apiFetch } from "@/lib/api/client";
import type { AiChatConfig } from "@/lib/schemas/ai-chat";
import { useAuth } from "@/providers/auth-provider";

/**
 * O modelo da conversa. Só há o que trocar numa conversa que já existe (o envio não aceita modelo);
 * antes disso, mostra o padrão.
 */
export function ModelPicker({
  config,
  thread,
  disabled,
}: {
  config: AiChatConfig;
  thread: { id: string; modelId: string | null } | undefined;
  disabled: boolean;
}) {
  const queryClient = useQueryClient();
  const tenantId = useAuth().tenant?.id ?? "";
  const change = useMutation({
    mutationFn: ({ id, modelId }: { id: string; modelId: string | null }) =>
      apiFetch(`/api/ai/threads/${id}`, { method: "PATCH", body: JSON.stringify({ modelId }) }),
    onSuccess: (_data, { id }) => queryClient.invalidateQueries({ queryKey: aiKeys.thread(tenantId, id) }),
    onError: (error) => toast.error(error.message),
  });

  if (!thread || !config.modelChoiceEnabled || config.models.length === 0) {
    return <span>{config.defaultModel?.label}</span>;
  }
  // Modelo desligado ou de chave recusada: aparece assim para dar para trocar, inclusive pelo padrão.
  const missing = thread.modelId !== null && !config.models.some(({ id }) => id === thread.modelId);

  return (
    <label className="flex min-w-0 items-center gap-1">
      <span className="sr-only">{labels.model}</span>
      <select
        value={thread.modelId ?? ""}
        disabled={disabled || change.isPending}
        onChange={(event) => change.mutate({ id: thread.id, modelId: event.target.value || null })}
        className="min-h-7 min-w-0 max-w-full rounded-md border border-input bg-background px-1.5"
      >
        <option value="">{labels.modelDefault(config.defaultModel?.label ?? null)}</option>
        {missing ? (
          <option value={thread.modelId ?? ""} disabled>
            {labels.modelMissing}
          </option>
        ) : null}
        {config.models.map((model) => (
          <option key={model.id} value={model.id}>
            {model.label}
          </option>
        ))}
      </select>
    </label>
  );
}
