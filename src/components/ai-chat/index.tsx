import { lazy, Suspense } from "react";
import { useChatInfo } from "@/components/ai-chat/area";
import { labels } from "@/components/ai-chat/labels";
import { useScopeReady } from "@/components/ai-chat/root";

/** As únicas exportações que o resto do app usa. O SDK e o markdown só chegam pelos `lazy`. */
export { AdminChatArea, PortalChatArea } from "@/components/ai-chat/area";
export { ASSISTANT_NAME } from "@/components/ai-chat/labels";
export { AiChatLauncher } from "@/components/ai-chat/launcher";
export { AiChatRoot, AiChatScope } from "@/components/ai-chat/root";

const Page = lazy(() => import("@/components/ai-chat/page"));
const Settings = lazy(() => import("@/components/ai-chat/settings/settings-panel"));
const AdminSettings = lazy(() => import("@/components/ai-chat/settings/admin-panel"));

const loading = <p className="p-4 text-sm text-muted-foreground">{labels.loading}</p>;
const notFound = <p className="p-4 text-sm text-muted-foreground">{labels.notFound}</p>;

export function AiAssistantPage() {
  const enabled = useChatInfo()?.enabled;
  const ready = useScopeReady();
  if (!enabled) return notFound;

  return <Suspense fallback={loading}>{ready ? <Page /> : loading}</Suspense>;
}

export function AiSettingsPanel() {
  const manage = useChatInfo()?.manage;
  if (!manage) return notFound;

  return (
    <Suspense fallback={loading}>
      <Settings />
    </Suspense>
  );
}

/** O cartão de `/admin/ia`. Quem monta confere `ai.adminChat.manage`. */
export const AiAdminSettingsPanel = () => (
  <Suspense fallback={loading}>
    <AdminSettings />
  </Suspense>
);
