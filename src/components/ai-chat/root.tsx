import { lazy, Suspense, useEffect } from "react";
import { useChatArea, useChatInfo, useChatPerson } from "@/components/ai-chat/area";
import { SHORTCUT_KEY } from "@/components/ai-chat/labels";
import { enterScope, leaveScope, togglePanel, useAiChatStore } from "@/components/ai-chat/store";

const AiPanel = lazy(() => import("@/components/ai-chat/panel"));

/** A pessoa e a organização (ou a administração, ou o portal) donas do que está no store. */
function useScope() {
  const personId = useChatPerson();
  const { key } = useChatArea();
  return personId && key ? `${personId}:${key}` : null;
}

/** Enquanto o store não é desta pessoa nesta área, nada dele aparece. */
export function useScopeReady() {
  const scope = useScope();
  return useAiChatStore((state) => scope !== null && state.scope === scope);
}

/** O store é desta pessoa nesta área enquanto isto estiver montado. */
export function AiChatScope() {
  const scope = useScope();

  useEffect(() => {
    if (!scope) return;
    enterScope(scope);
    return leaveScope;
  }, [scope]);

  return null;
}

/**
 * Montado uma vez no layout do `/app` e no do `/admin`. Sair do layout (logout, troca de organização, área pública)
 * zera o store; o turno em curso segue no servidor.
 */
export function AiChatRoot() {
  const enabled = Boolean(useChatInfo()?.enabled);
  const ready = useScopeReady();
  const opened = useAiChatStore((state) => state.opened);

  useEffect(() => {
    if (!enabled) return;
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      if (event.key.toLowerCase() !== SHORTCUT_KEY) return;
      event.preventDefault();
      togglePanel();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);

  return (
    <>
      <AiChatScope />
      {enabled && ready && opened ? (
        <Suspense fallback={null}>
          <AiPanel />
        </Suspense>
      ) : null}
    </>
  );
}
