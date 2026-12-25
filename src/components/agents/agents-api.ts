import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api/client";
import type {
  AgentDetail,
  AgentListItem,
  AgentOptions,
  AgentPublishPreview,
  AgentSettingsView,
  AgentUsage,
  AgentVersionDetail,
  AgentVersionSummary,
} from "@/lib/schemas/agent";
import { useAuth } from "@/providers/auth-provider";

/** Dados das telas de agentes. A chave leva o tenant: trocar de organização não mostra o cache da outra. */

export function useAgentsKey() {
  const { tenant } = useAuth();

  return ["agents", tenant?.id] as const;
}

function useAgentsQuery<T>(path: string, key: readonly unknown[], enabled = true) {
  const base = useAgentsKey();

  return useQuery({
    queryKey: [...base, ...key],
    queryFn: () => apiFetch<T>(path),
    enabled,
    retry: false,
  });
}

export const useAgentList = () =>
  useAgentsQuery<{ agents: AgentListItem[] }>("/api/agents", ["list"]);

export const useAgent = (id: string) =>
  useAgentsQuery<{ agent: AgentDetail }>(`/api/agents/${id}`, ["detail", id]);

export const useAgentOptions = (id: string, enabled: boolean) =>
  useAgentsQuery<AgentOptions>(`/api/agents/options?agentId=${id}`, ["options", id], enabled);

export const useAgentVersions = (id: string) =>
  useAgentsQuery<{ versions: AgentVersionSummary[] }>(`/api/agents/${id}/versions`, ["versions", id]);

export const useAgentVersion = (id: string, versionId: string) =>
  useAgentsQuery<{ version: AgentVersionDetail }>(
    `/api/agents/${id}/versions/${versionId}`,
    ["version", id, versionId],
    Boolean(versionId),
  );

export const usePublishPreview = (id: string, enabled: boolean) =>
  useAgentsQuery<{ preview: AgentPublishPreview }>(
    `/api/agents/${id}/publish/preview`,
    ["preview", id],
    enabled,
  );

export const useAgentSettings = () =>
  useAgentsQuery<AgentSettingsView>("/api/agents/settings", ["settings"]);

export const useAgentUsage = (enabled: boolean) =>
  useAgentsQuery<AgentUsage>("/api/agents/usage", ["usage"], enabled);

type Request = { path: string; method: "POST" | "PUT" | "PATCH" | "DELETE"; body?: unknown };

/** Escrita: recarrega tudo dos agentes. `silent`: quem chama trata o erro. */
export function useAgentMutation<T = { ok: true }>({
  success,
  silent = false,
}: { success?: string; silent?: boolean } = {}) {
  const queryClient = useQueryClient();
  const key = useAgentsKey();

  return useMutation({
    mutationFn: ({ path, method, body }: Request) =>
      apiFetch<T>(path, { method, body: body === undefined ? undefined : JSON.stringify(body) }),
    onSuccess: async () => {
      if (success) toast.success(success);
      await queryClient.invalidateQueries({ queryKey: key });
    },
    onError: (error) => {
      if (!silent) toast.error(error.message);
    },
  });
}
