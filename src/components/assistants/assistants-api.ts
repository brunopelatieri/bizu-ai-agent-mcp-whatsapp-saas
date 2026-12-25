import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api/client";
import type {
  AssistantPage,
  AssistantSettingsView,
  MyAssistants,
  TeamAssistantConnection,
} from "@/lib/schemas/assistants";
import { useAuth } from "@/providers/auth-provider";

/** Dados das telas de assistentes. A chave leva o tenant: trocar de organização não mostra o cache da outra. */
function useAssistantsKey() {
  const { tenant } = useAuth();

  return ["assistants", tenant?.id] as const;
}

function useAssistantsQuery<T>(path: string, key: readonly unknown[], enabled = true) {
  const base = useAssistantsKey();

  return useQuery({
    queryKey: [...base, ...key],
    queryFn: () => apiFetch<T>(path),
    enabled,
    retry: false,
  });
}

export const useMyAssistants = () =>
  useAssistantsQuery<MyAssistants>("/api/me/assistants/connections", ["mine"]);

export const useAssistantSettings = () =>
  useAssistantsQuery<AssistantSettingsView>("/api/assistants/settings", ["settings"]);

export const useTeamConnections = (page: number) =>
  useAssistantsQuery<AssistantPage<TeamAssistantConnection>>(
    `/api/assistants/connections?page=${page}`,
    ["team", page],
  );

/** Revoga pelo caminho dado (a própria, da organização ou pela plataforma) e recarrega as listas. */
export function useRevokeConnection() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (path: string) => apiFetch(path, { method: "DELETE" }),
    onSuccess: () => toast.success("Conexão revogada."),
    onError: (error: Error) => toast.error(error.message),
    // Também no erro: a conexão pode já ter caído por outro caminho.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: ["assistants"] }),
        queryClient.invalidateQueries({ queryKey: ["admin"] }),
      ]),
  });
}
