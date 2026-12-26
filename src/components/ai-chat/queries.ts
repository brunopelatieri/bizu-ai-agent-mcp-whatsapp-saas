import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import { apiFetch } from "@/lib/api/client";
import type { AiChatConfig, AiThreadDetail, AiThreadList } from "@/lib/schemas/ai-chat";

/** Toda chave leva a organização: cache de uma nunca serve a outra. */
export const aiKeys = {
  config: (tenantId: string) => ["ai", tenantId, "config"] as const,
  threads: (tenantId: string) => ["ai", tenantId, "threads"] as const,
  thread: (tenantId: string, id: string) => ["ai", tenantId, "thread", id] as const,
  settings: (tenantId: string) => ["ai", tenantId, "settings"] as const,
  activity: (tenantId: string) => ["ai", tenantId, "activity"] as const,
  usage: (tenantId: string) => ["ai", tenantId, "usage"] as const,
  keys: (tenantId: string) => ["ai", tenantId, "keys"] as const,
};

export const configQuery = (tenantId: string) =>
  queryOptions({
    queryKey: aiKeys.config(tenantId),
    queryFn: () => apiFetch<AiChatConfig>("/api/ai/config"),
    retry: false,
  });

/** A primeira página é a mais nova; as seguintes, as anteriores. */
export const threadQuery = (tenantId: string, id: string) =>
  infiniteQueryOptions({
    queryKey: aiKeys.thread(tenantId, id),
    queryFn: ({ pageParam }) =>
      apiFetch<AiThreadDetail>(`/api/ai/threads/${id}${pageParam ? `?before=${pageParam}` : ""}`),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.nextBefore,
    retry: false,
  });

export const threadsQuery = (tenantId: string, status: "active" | "archived", q: string) =>
  infiniteQueryOptions({
    queryKey: [...aiKeys.threads(tenantId), status, q],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ status });
      if (q) params.set("q", q);
      if (pageParam) params.set("cursor", pageParam);
      return apiFetch<AiThreadList>(`/api/ai/threads?${params}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });
