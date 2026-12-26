import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { apiFetch } from "@/lib/api/client";
import type {
  KnowledgeBaseList,
  KnowledgeBaseView,
  KnowledgeChunkView,
  KnowledgeDocumentView,
  KnowledgeReindexView,
  KnowledgeSearchResult,
} from "@/lib/schemas/knowledge";
import { useAuth } from "@/providers/auth-provider";

const PATH = "/api/knowledge";

export type BaseDetail = {
  base: KnowledgeBaseView;
  /** Com sinal de dado pessoal e sem confirmação. */
  flaggedDocuments: { id: string; title: string }[];
};

export type DocumentDetail = {
  document: KnowledgeDocumentView;
  chunks: KnowledgeChunkView[];
  total: number;
};

export type FindMatch = {
  documentId: string;
  title: string;
  seq: number | null;
  content: string;
};

/** As chaves levam o tenant: trocar de organização não mostra o cache da anterior. */
function useKey() {
  const { tenant } = useAuth();
  return ["knowledge", tenant?.id] as const;
}

export function useBases() {
  const key = useKey();

  return useQuery({
    queryKey: [...key, "bases"],
    queryFn: () => apiFetch<KnowledgeBaseList>(`${PATH}/bases`),
  });
}

export function useEmbeddingModels(enabled: boolean) {
  const key = useKey();

  return useQuery({
    queryKey: [...key, "options"],
    queryFn: () =>
      apiFetch<{ embeddingModels: { ref: string; label: string }[] }>(`${PATH}/options`),
    enabled,
  });
}

export function useBase(baseId: string) {
  const key = useKey();

  return useQuery({
    queryKey: [...key, "base", baseId],
    queryFn: () => apiFetch<BaseDetail>(`${PATH}/bases/${baseId}`),
  });
}

const working = (document: KnowledgeDocumentView) =>
  document.status === "pending" || document.status === "processing";

export function useDocuments(baseId: string, page: number) {
  const key = useKey();

  return useQuery({
    queryKey: [...key, "documents", baseId, page],
    queryFn: () =>
      apiFetch<{ documents: KnowledgeDocumentView[]; total: number }>(
        `${PATH}/bases/${baseId}/documents?page=${page}`,
      ),
    placeholderData: keepPreviousData,
    // Só enquanto há documento sendo preparado: a situação muda sem a pessoa fazer nada.
    refetchInterval: (query) => (query.state.data?.documents.some(working) ? 5000 : false),
  });
}

export function useDocument(documentId: string, page: number) {
  const key = useKey();

  return useQuery({
    queryKey: [...key, "document", documentId, page],
    queryFn: () => apiFetch<DocumentDetail>(`${PATH}/documents/${documentId}?page=${page}`),
    placeholderData: keepPreviousData,
    refetchInterval: (query) =>
      query.state.data && working(query.state.data.document) ? 5000 : false,
  });
}

/** A troca do modelo de vetores: relida enquanto está em curso, que é quando muda sozinha. */
export function useReindex(baseId: string) {
  const key = useKey();

  return useQuery({
    queryKey: [...key, "reindex", baseId],
    queryFn: () => apiFetch<KnowledgeReindexView>(`${PATH}/bases/${baseId}/reindex`),
    refetchInterval: (query) => (query.state.data?.status === "reindexing" ? 5000 : false),
  });
}

/**
 * A busca da tela "testar busca". É pedida a cada envio, e não guardada: cada uma chama o modelo.
 */
export function useKnowledgeSearch(baseId: string) {
  return useMutation({
    mutationFn: (q: string) =>
      apiFetch<KnowledgeSearchResult>(
        `${PATH}/search?${new URLSearchParams({ q, baseIds: baseId })}`,
      ),
  });
}

export type KnowledgeAction = {
  path: string;
  method: "POST" | "PATCH" | "DELETE";
  body?: unknown;
  form?: FormData;
};

/** Toda mudança relê as telas da base e mostra o erro da API. */
export function useKnowledgeMutation<T = unknown>(success?: string) {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: ({ path, method, body, form }: KnowledgeAction) =>
      apiFetch<T>(`${PATH}${path}`, {
        method,
        body: form ?? (body === undefined ? undefined : JSON.stringify(body)),
      }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ["knowledge"] });
      if (success) toast.success(success);
    },
    onError: (error) => toast.error(error.message),
  });
}
