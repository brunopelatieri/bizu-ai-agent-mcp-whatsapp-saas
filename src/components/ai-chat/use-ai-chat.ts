import { Chat, useChat } from "@ai-sdk/react";
import { type QueryClient, useInfiniteQuery, useQueryClient, type InfiniteData } from "@tanstack/react-query";
import { DefaultChatTransport } from "ai";
import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { type ChatArea, useChatArea } from "@/components/ai-chat/area";
import { toDraftFile, toFilePart } from "@/components/ai-chat/attachments";
import { errorLabels } from "@/components/ai-chat/labels";
import { aiKeys, threadQuery } from "@/components/ai-chat/queries";
import { screenOf } from "@/components/ai-chat/screen-context";
import {
  type AiUIMessage,
  type Failure,
  rotateFreshId,
  setDraft,
  setFailure,
  setFiles,
  setRecovering,
  setUnsaved,
  useAiChatStore,
} from "@/components/ai-chat/store";
import { blocksOf, sourcesOf, type ViewBlock, type ViewSource } from "@/components/ai-chat/tool-parts";
import { ApiError, apiFetch } from "@/lib/api/client";
import type { AiMessageStatus } from "@/lib/ai/constants";
import {
  AI_ATTACHMENTS_MAX,
  type AiDecisionResult,
  type AiFilePart,
  type AiThreadDetail,
  isFilePart,
} from "@/lib/schemas/ai-chat";

export type ViewMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  /** Texto e ferramentas, na ordem. */
  blocks: ViewBlock[];
  /** Quantas partes o servidor tem gravadas. Vazio: só existe no stream. */
  saved?: number;
  sources: ViewSource[];
  files: AiFilePart[];
  status?: AiMessageStatus;
  errorCode?: string | null;
  modelLabel?: string | null;
  fallback?: boolean;
};

const POLL_MS = 2_000;

export const textOf = (parts: unknown[]) =>
  parts
    .flatMap((part) => {
      const { type, text } = part as { type?: string; text?: string };
      return type === "text" && text ? [text] : [];
    })
    .join("\n\n");

/** Os anexos de uma mensagem: do histórico (`file`) ou do envio em curso (`data-attachment`). */
const filesIn = (parts: unknown[]): AiFilePart[] =>
  parts.flatMap((part) => {
    const { type, data } = part as { type?: string; data?: unknown };
    const file = type === "data-attachment" ? data : part;
    return isFilePart(file) ? [file] : [];
  });

/** O erro do stream e o de antes dele trazem o mesmo JSON `{ error, code }`. */
function parseFailure(error: Error): Failure {
  // `fetch` e a leitura do corpo lançam `TypeError` quando a conexão cai.
  if (error instanceof TypeError) return { code: "NETWORK", message: errorLabels.NETWORK ?? "" };
  try {
    const body = JSON.parse(error.message) as { error?: string; code?: string };
    return { code: body.code, message: body.error ?? errorLabels.AI_ERROR ?? "" };
  } catch {
    return { message: errorLabels.AI_ERROR ?? "" };
  }
}

/**
 * Compara o que foi enviado com o que o servidor tem. Gravado: o histórico passa a mandar. Não
 * gravado: a mensagem volta para a caixa de texto.
 */
function reconcile(id: string, data: InfiniteData<AiThreadDetail> | undefined) {
  const { chats, sent, failures } = useAiChatStore.getState();
  const chat = chats.get(id);
  const turn = sent.get(id);
  setRecovering(id, undefined);
  if (!chat || !turn) return;

  sent.delete(id);
  const saved =
    turn.continued !== undefined ||
    data?.pages[0]?.messages.some(({ role, seq }) => role === "user" && seq > turn.before);
  if (saved) {
    setUnsaved(id, false);
    // A conexão caiu, mas o turno segue no servidor: não é erro.
    if (failures[id]?.code === "NETWORK") setFailure(id, undefined);
  } else {
    setDraft(id, turn.text);
    // Sem repetir e sem passar do limite: a pessoa pode ter escolhido outros enquanto isso.
    const restored = new Set(turn.files.map(({ key }) => key));
    setFiles(id, (current) =>
      [...turn.files, ...current.filter(({ key }) => !restored.has(key))].slice(0, AI_ATTACHMENTS_MAX),
    );
  }
  chat.messages = [];
}

function invalidateTurn(queryClient: QueryClient, { key }: ChatArea) {
  void queryClient.invalidateQueries({ queryKey: aiKeys.threads(key) });
  // Uso do mês, aviso e modelo: também é por aqui que uma sessão vencida é percebida.
  void queryClient.invalidateQueries({ queryKey: aiKeys.config(key) });
}

async function settle(queryClient: QueryClient, area: ChatArea, chat: Chat<AiUIMessage>) {
  const id = chat.id;
  // Conversa apagada ou organização trocada: nada a conferir.
  if (useAiChatStore.getState().chats.get(id) !== chat) return;

  try {
    reconcile(id, await queryClient.fetchInfiniteQuery({ ...threadQuery(area, id), staleTime: 0 }));
  } catch (error) {
    if (error instanceof ApiError && error.status === 404) reconcile(id, undefined);
    else setRecovering(id, Date.now());
  }
  invalidateTurn(queryClient, area);
}

function chatFor(queryClient: QueryClient, area: ChatArea, id: string) {
  const { chats } = useAiChatStore.getState();
  const found = chats.get(id);
  if (found) return found;

  const chat: Chat<AiUIMessage> = new Chat<AiUIMessage>({
    id,
    transport: new DefaultChatTransport<AiUIMessage>({
      api: `${area.api}/chat`,
      credentials: "same-origin",
      // Só a mensagem nova: o histórico é do servidor, e qualquer outra chave é 400 (C13).
      prepareSendMessagesRequest: ({ messages, body }) => {
        // Quem decide que há o que continuar é o servidor.
        if (body?.kind === "continue") return { body: { threadId: id, kind: "continue" } };
        const parts = messages.at(-1)?.parts ?? [];
        const attachments = filesIn(parts).map(({ fileId }) => ({ fileId }));
        return {
          body: {
            threadId: id,
            kind: "message",
            message: { text: textOf(parts), ...(attachments.length > 0 && { attachments }) },
            // No momento do envio: a pessoa pode ter trocado de tela com o painel aberto.
            ...(area.kind === "app" && { screen: screenOf(window.location.pathname) }),
          },
        };
      },
    }),
    onError: (error) => setFailure(id, parseFailure(error)),
    onFinish: () => void settle(queryClient, area, chat),
  });
  chats.set(id, chat);
  return chat;
}

/** A conversa na tela: o histórico do servidor mais o turno em curso neste navegador. */
export function useAiChat(threadId: string | null, onStart: (id: string) => void) {
  const queryClient = useQueryClient();
  const area = useChatArea();
  const freshId = useAiChatStore((state) => state.freshId);
  const id = threadId ?? freshId;
  const unsaved = useAiChatStore((state) => state.unsaved[id] ?? false);
  const failure = useAiChatStore((state) => state.failures[id]);
  const recovering = useAiChatStore((state) => state.recovering[id]);
  const chat = chatFor(queryClient, area, id);
  const { messages: live, status } = useChat<AiUIMessage>({ chat, throttle: 50 });
  const streaming = status === "submitted" || status === "streaming";

  // A conversa nova já está na tela pelo id dela: a próxima ganha outro.
  useEffect(() => {
    if (threadId && threadId === freshId) rotateFreshId();
  }, [threadId, freshId]);

  const query = useInfiniteQuery({
    ...threadQuery(area, id),
    enabled: threadId !== null && (!unsaved || recovering !== undefined) && !streaming,
    // Turno sem stream aqui (tela recarregada, outra aba, conexão caída): consulta até terminar.
    refetchInterval: ({ state }) =>
      recovering !== undefined || state.data?.pages[0]?.activeTurn ? POLL_MS : false,
  });

  useEffect(() => {
    if (recovering === undefined) return;
    if (query.data && query.dataUpdatedAt > recovering) reconcile(id, query.data);
    else if (query.error instanceof ApiError && query.error.status === 404) reconcile(id, undefined);
  }, [id, recovering, query.data, query.dataUpdatedAt, query.error]);

  const activeTurn = query.data?.pages[0]?.activeTurn ?? false;
  const wasActive = useRef(false);
  useEffect(() => {
    if (wasActive.current && !activeTurn) invalidateTurn(queryClient, area);
    wasActive.current = activeTurn;
  }, [activeTurn, queryClient, area]);

  const history: ViewMessage[] = [...(query.data?.pages ?? [])]
    .reverse()
    .flatMap((page) => page.messages)
    .map(({ parts, ...message }) => ({
      ...message,
      text: textOf(parts),
      blocks: blocksOf(parts, message.status === "streaming"),
      saved: parts.length,
      sources: sourcesOf(parts),
      files: filesIn(parts),
    }));
  const { sent, chats } = useAiChatStore.getState();
  // A continuação escreve na mesma mensagem: até o servidor devolver a versão nova, as duas se somam.
  const continued = sent.get(id)?.continued;
  const more = continued === undefined ? undefined : live.at(-1);
  const joined = history.map((message) =>
    more && message.id === more.id && message.saved === continued
      ? {
          ...message,
          status: undefined,
          text: [message.text, textOf(more.parts)].filter(Boolean).join("\n\n"),
          blocks: [
            ...message.blocks,
            ...blocksOf(more.parts, streaming).map((block) => ({ ...block, key: `+${block.key}` })),
          ],
          sources: [...message.sources, ...sourcesOf(more.parts)],
        }
      : message,
  );
  const known = new Set(history.map((message) => message.id));
  // Entre a gravação e a limpeza do chat, o turno estaria nas duas listas.
  const reflected =
    continued !== undefined || (!streaming && live.some((message) => known.has(message.id)));
  const current: ViewMessage[] = reflected
    ? []
    : live.map((message) => ({
        id: message.id,
        role: message.role === "user" ? "user" : "assistant",
        text: textOf(message.parts),
        blocks: blocksOf(message.parts, streaming),
        sources: sourcesOf(message.parts),
        files: filesIn(message.parts),
        modelLabel: message.metadata?.modelLabel,
        fallback: message.metadata?.fallback,
      }));
  const messages = [...joined, ...current];
  const busy = streaming || activeTurn;

  // O turno anterior ainda está sendo conferido (`settle`): outro por cima sumiria com ele. E sem o
  // histórico não dá para saber depois se a mensagem foi gravada. O rascunho fica na caixa.
  const ready = !busy && !sent.has(id) && (threadId === null || unsaved || query.data !== undefined);

  /** `resend`: os anexos da pergunta repetida. Sem ele, vão os da caixa de texto. */
  function send(text: string, resend?: AiFilePart[]) {
    // Relê o mapa: dois envios no mesmo instante ainda não passaram por outra renderização.
    if (!ready || sent.has(id)) return;
    const drafts = resend?.map(toDraftFile) ?? useAiChatStore.getState().files[id] ?? [];
    const files = resend ?? drafts.flatMap((draft) => (draft.attachment ? [toFilePart(draft.attachment)] : []));
    // Arquivo subindo ou recusado: a mensagem não sai sem ele sem a pessoa perceber.
    if (files.length !== drafts.length) return;
    sent.set(id, { text, before: query.data?.pages[0]?.messages.at(-1)?.seq ?? 0, files: drafts });
    setFailure(id, undefined);
    setDraft(id, "");
    if (!resend) setFiles(id, () => []);
    if (!threadId) {
      setUnsaved(id, true);
      onStart(id);
    }
    void chat.sendMessage({
      parts: [
        ...files.map((data) => ({ type: "data-attachment" as const, data })),
        { type: "text", text },
      ],
    });
  }

  /**
   * O clique no cartão. Decidido, o assistente segue sabendo o que aconteceu; cancelado, ele nem é chamado.
   * O servidor decide tudo pelo que tem gravado: daqui só vai o id.
   */
  async function decide(confirmationId: string, action: "confirm" | "refuse") {
    if (!ready || sent.has(id)) return;
    let continues = false;
    try {
      const result = await apiFetch<AiDecisionResult>(
        `${area.api}/threads/${id}/confirmations/${confirmationId}/${action}`,
        { method: "POST" },
      );
      continues = result.continues;
    } catch (error) {
      const { code, message } = error as ApiError;
      toast.error((code && errorLabels[code]) || message);
    }
    const { data } = await query.refetch();
    const answer = data?.pages[0]?.messages.at(-1);
    if (!continues || !answer || sent.has(id) || chats.get(id) !== chat) return;

    sent.set(id, { text: "", before: answer.seq, files: [], continued: answer.parts.length });
    setFailure(id, undefined);
    void chat.sendMessage(undefined, { body: { kind: "continue" } });
  }

  async function stop() {
    // O servidor primeiro: só o `stop()` do navegador o deixaria respondendo.
    try {
      await apiFetch(`${area.api}/threads/${id}/stop`, { method: "POST" });
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 404)) toast.error((error as Error).message);
    }
    await chat.stop();
    await queryClient.invalidateQueries({ queryKey: aiKeys.thread(area.key, id) });
  }

  return {
    id,
    threadId,
    messages,
    busy,
    /** Dá para enviar agora: nada em curso, nada por conferir, histórico carregado. */
    ready,
    remote: activeTurn && !streaming,
    failure,
    thread: query.data?.pages[0]?.thread,
    loading: query.isLoading,
    loadError: threadId !== null && !unsaved && !query.data ? query.error : null,
    reload: () => void query.refetch(),
    hasOlder: query.hasNextPage,
    loadingOlder: query.isFetchingNextPage,
    loadOlder: () => void query.fetchNextPage(),
    send,
    decide,
    stop: () => void stop(),
  };
}

export type AiChatSession = ReturnType<typeof useAiChat>;
