import type { Chat } from "@ai-sdk/react";
import type { UIMessage } from "ai";
import { create } from "zustand";
import type { AiAttachment, AiMessageMetadata } from "@/lib/schemas/ai-chat";

/**
 * Estado do chat fora da árvore de rotas, para o stream sobreviver à navegação dentro do `/app`.
 * Tudo pertence a um `scope` (pessoa e organização): sair dele zera, e a conversa de uma organização
 * nunca aparece em outra. Entra no pacote principal: nada do SDK além de tipos.
 */

export type AiUIMessage = UIMessage<AiMessageMetadata>;
export type Failure = { code?: string; message: string };
/** Anexo da próxima mensagem. Sem `attachment` nem `error`: ainda está subindo. */
export type DraftFile = {
  key: string;
  name: string;
  mime: string;
  preview?: string;
  attachment?: AiAttachment;
  error?: string;
};
/** O turno enviado e ainda não conferido com o servidor. */
export type SentTurn = {
  text: string;
  before: number;
  files: DraftFile[];
  /** Continuação depois de um clique: quantas partes a resposta já tinha. Não há mensagem nova. */
  continued?: number;
};

type State = {
  scope: string | null;
  open: boolean;
  /** O painel já foi aberto: só então o pacote dele é baixado. */
  opened: boolean;
  /** Conversa do painel; `null` é uma conversa nova. */
  threadId: string | null;
  /** O id da próxima conversa nova. */
  freshId: string;
  chats: Map<string, Chat<AiUIMessage>>;
  sent: Map<string, SentTurn>;
  /** Criadas aqui e ainda não confirmadas no servidor: não há o que buscar. */
  unsaved: Record<string, boolean>;
  failures: Record<string, Failure | undefined>;
  drafts: Record<string, string>;
  files: Record<string, DraftFile[] | undefined>;
  /** Desde quando se consulta o servidor porque a conexão caiu. */
  recovering: Record<string, number | undefined>;
};

const empty = (scope: string | null): State => ({
  scope,
  open: false,
  opened: false,
  threadId: null,
  freshId: scope ? crypto.randomUUID() : "",
  chats: new Map(),
  sent: new Map(),
  unsaved: {},
  failures: {},
  drafts: {},
  files: {},
  recovering: {},
});

export const useAiChatStore = create<State>(() => empty(null));

const set = useAiChatStore.setState;
const get = useAiChatStore.getState;

function reset(scope: string | null) {
  const { chats } = get();
  const live = [...chats.values()];
  // Primeiro sai do mapa: o fim de um stream antigo não encontra a conversa e não faz nada.
  chats.clear();
  set(empty(scope));
  for (const chat of live) void chat.stop();
}

export const enterScope = (scope: string) => {
  if (get().scope !== scope) reset(scope);
};
export const leaveScope = () => reset(null);

export const setPanelOpen = (open: boolean) => set(open ? { open, opened: true } : { open });
export const togglePanel = () => setPanelOpen(!get().open);
export const showThread = (threadId: string | null) => set({ threadId });
/** Gera outro id só quando o atual já virou uma conversa: o rascunho não enviado fica. */
export const rotateFreshId = () => set({ freshId: crypto.randomUUID() });

export const setDraft = (id: string, text: string) =>
  set((state) => ({ drafts: { ...state.drafts, [id]: text } }));
export const setFiles = (id: string, change: (files: DraftFile[]) => DraftFile[]) =>
  set((state) => ({ files: { ...state.files, [id]: change(state.files[id] ?? []) } }));
export const setFailure = (id: string, failure: Failure | undefined) =>
  set((state) => ({ failures: { ...state.failures, [id]: failure } }));
export const setUnsaved = (id: string, value: boolean) =>
  set((state) => ({ unsaved: { ...state.unsaved, [id]: value } }));
export const setRecovering = (id: string, since: number | undefined) =>
  set((state) => ({ recovering: { ...state.recovering, [id]: since } }));

export function forgetThread(id: string) {
  const { chats, sent, threadId } = get();
  const chat = chats.get(id);
  chats.delete(id);
  sent.delete(id);
  void chat?.stop();
  if (threadId === id) set({ threadId: null });
}
