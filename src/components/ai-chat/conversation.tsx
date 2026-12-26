import { useQuery } from "@tanstack/react-query";
import type { RefObject } from "react";
import { Link } from "react-router";
import { QueryState } from "@/components/admin/query-state";
import { type ChatArea, useChatArea } from "@/components/ai-chat/area";
import { acceptedTypes } from "@/components/ai-chat/attachments";
import { Composer } from "@/components/ai-chat/composer";
import { labels, portalLabels } from "@/components/ai-chat/labels";
import { ModelPicker } from "@/components/ai-chat/model-picker";
import { NoticeGate } from "@/components/ai-chat/notice-gate";
import { configQuery } from "@/components/ai-chat/queries";
import { setDraft } from "@/components/ai-chat/store";
import { ThreadView } from "@/components/ai-chat/thread-view";
import type { AiChatSession } from "@/components/ai-chat/use-ai-chat";
import type { AiChatConfig } from "@/lib/schemas/ai-chat";

/** O mesmo modelo que o servidor escolheria: o da conversa, se ainda é oferecido, ou o padrão. */
export const modelInUse = (config: AiChatConfig, modelId: string | null | undefined) =>
  config.models.find(({ id }) => id === modelId) ?? config.defaultModel;

/** Três, das áreas ligadas para a pessoa; o que faltar vem das que não pedem dado nenhum. */
const suggestionsFor = (config: AiChatConfig, consults: boolean, { text }: ChatArea) =>
  [
    ...(consults ? config.areas.map((area) => labels.areaSuggestions[area]) : []),
    ...text.suggestions,
  ].slice(0, 3);

/** No portal, sem os motivos de dentro da organização. */
function portalClosedReason({ readOnly, defaultModel, usage }: AiChatConfig, chat: AiChatSession) {
  if (readOnly) return portalLabels.readOnly;
  if (chat.thread && !chat.thread.writable) return labels.closedThread;
  if (!defaultModel) return portalLabels.unavailable;
  // Com resposta em curso, a última mensagem do dia já está contada, e a caixa ainda serve para parar.
  if (usage && usage.used >= usage.limit && !chat.busy) return portalLabels.limitReached(usage.limit);
  return null;
}

/** Por que não dá para escrever agora, ou `null`. */
function closedReason(config: AiChatConfig, chat: AiChatSession, { kind, settings }: ChatArea) {
  if (kind === "portal") return portalClosedReason(config, chat);
  if (config.readOnly) return labels.readOnly;
  if (chat.thread?.status === "archived") return labels.archivedThread;
  if (chat.thread && !chat.thread.writable) return labels.closedThread;

  const link = (to: string, text: string) => (
    <Link to={to} className="font-medium text-primary hover:underline">
      {text}
    </Link>
  );
  const model = modelInUse(config, chat.thread?.modelId);
  if (!model && config.keyRefused) {
    return (
      <p>
        {labels.keyRefused}{" "}
        {config.canManage ? link(settings, labels.fixKey) : labels.askOwner}
      </p>
    );
  }
  if (!model) {
    return (
      <p>
        {labels.notConfigured} {config.canManage ? link(settings, labels.configure) : null}
      </p>
    );
  }
  // Com a chave da organização, a cota do plano não vale. No `/admin` não há cota.
  if (!model.ownKey && config.usage && config.usage.used >= config.usage.limit) {
    return (
      <p>
        {labels.limitReached(config.usage.used, config.usage.limit)}{" "}
        {config.canManage ? (
          <>
            {link("/app/assinatura", labels.changePlan)} {labels.or}{" "}
            {link(settings, labels.useOwnKey)}.
          </>
        ) : null}
      </p>
    );
  }
  return null;
}

/** Aviso, mensagens e caixa de texto: o miolo do painel e da página. */
export function Conversation({
  chat,
  inputRef,
  onEscape,
}: {
  chat: AiChatSession;
  inputRef: RefObject<HTMLTextAreaElement | null>;
  onEscape?: () => void;
}) {
  const area = useChatArea();
  const query = useQuery(configQuery(area));
  const config = query.data;

  if (!config) {
    return (
      <div className="min-h-0 flex-1 p-4">
        <QueryState {...query}>{null}</QueryState>
      </div>
    );
  }
  // Em somente leitura não há o que aceitar: o histórico é só lido.
  if (!config.notice.accepted && !config.readOnly) return <NoticeGate notice={config.notice} />;

  if (chat.loadError) {
    return (
      <div className="min-h-0 flex-1 p-4">
        <QueryState isPending={false} isError error={chat.loadError} refetch={chat.reload}>
          {null}
        </QueryState>
      </div>
    );
  }

  const closed = closedReason(config, chat, area);
  const model = modelInUse(config, chat.thread?.modelId);
  const consults = model?.capabilities.includes("tools") ?? false;

  return (
    <>
      <ThreadView
        chat={chat}
        canSend={!closed}
        canConfirm={!config.readOnly && chat.thread?.status !== "archived"}
        empty={
          <div className="space-y-3">
            <p className="text-base font-medium text-foreground">{labels.emptyTitle}</p>
            {closed
              ? null
              : suggestionsFor(config, consults, area).map((suggestion) => (
                  <button
                    key={suggestion}
                    type="button"
                    onClick={() => {
                      setDraft(chat.id, suggestion);
                      inputRef.current?.focus();
                    }}
                    className="block min-h-11 w-full rounded-lg border border-border px-3 py-2 text-left hover:bg-muted"
                  >
                    {suggestion}
                  </button>
                ))}
          </div>
        }
      />
      <Composer
        id={chat.id}
        busy={chat.busy}
        ready={chat.ready}
        maxChars={config.maxInputChars}
        closed={closed}
        accepted={
          area.kind === "app" ? acceptedTypes(config, chat.threadId ? chat.thread : undefined) : null
        }
        inputRef={inputRef}
        onSend={chat.send}
        onStop={chat.stop}
        onEscape={onEscape}
        modelSlot={
          <>
            <ModelPicker
              config={config}
              thread={chat.threadId ? chat.thread : undefined}
              disabled={chat.busy || config.readOnly}
            />
            {model && !consults ? <span>{area.text.onlyChats}</span> : null}
            {area.kind === "portal" && config.usage && !closed ? (
              <span>{portalLabels.remaining(Math.max(0, config.usage.limit - config.usage.used))}</span>
            ) : null}
          </>
        }
      />
    </>
  );
}
