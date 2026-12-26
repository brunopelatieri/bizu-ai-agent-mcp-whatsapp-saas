import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import type { ChatArea } from "@/components/ai-chat/area";
import { apiFetch } from "@/lib/api/client";
import type { AiChatConfig, AiThreadDetail, AiThreadList } from "@/lib/schemas/ai-chat";

/** Toda chave leva a organização, ou `platform`: cache de uma nunca serve a outra. */
type Area = Pick<ChatArea, "key" | "api">;

export const aiKeys = {
  config: (tenantId: string) => ["ai", tenantId, "config"] as const,
  threads: (tenantId: string) => ["ai", tenantId, "threads"] as const,
  thread: (tenantId: string, id: string) => ["ai", tenantId, "thread", id] as const,
  settings: (tenantId: string) => ["ai", tenantId, "settings"] as const,
  activity: (tenantId: string) => ["ai", tenantId, "activity"] as const,
  usage: (tenantId: string) => ["ai", tenantId, "usage"] as const,
  keys: (tenantId: string) => ["ai", tenantId, "keys"] as const,
};

export const configQuery = ({ key, api }: Area) =>
  queryOptions({
    queryKey: aiKeys.config(key),
    queryFn: () => apiFetch<AiChatConfig>(`${api}/config`),
    retry: false,
  });

/** A primeira página é a mais nova; as seguintes, as anteriores. */
export const threadQuery = ({ key, api }: Area, id: string) =>
  infiniteQueryOptions({
    queryKey: aiKeys.thread(key, id),
    queryFn: ({ pageParam }) =>
      apiFetch<AiThreadDetail>(`${api}/threads/${id}${pageParam ? `?before=${pageParam}` : ""}`),
    initialPageParam: null as number | null,
    getNextPageParam: (last) => last.nextBefore,
    retry: false,
  });

export const threadsQuery = ({ key, api }: Area, status: "active" | "archived", q: string) =>
  infiniteQueryOptions({
    queryKey: [...aiKeys.threads(key), status, q],
    queryFn: ({ pageParam }) => {
      const params = new URLSearchParams({ status });
      if (q) params.set("q", q);
      if (pageParam) params.set("cursor", pageParam);
      return apiFetch<AiThreadList>(`${api}/threads?${params}`);
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    retry: false,
  });
