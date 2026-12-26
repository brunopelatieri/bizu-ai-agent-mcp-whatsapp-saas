import { AiAssistantPage, AiChatScope, PortalChatArea } from "@/components/ai-chat";
import { usePortalAuth } from "@/providers/portal-auth-provider";

/** O assistente do cliente na organização em uso. Sem ele ligado, a página não existe. */
export function PortalAssistantPage() {
  const { user, active, assistant } = usePortalAuth();
  if (!user || !active || !assistant) {
    return <p className="text-sm text-muted-foreground">Página não encontrada.</p>;
  }

  return (
    <PortalChatArea personId={user.id} tenantId={active.id}>
      <AiChatScope />
      {/* O cabeçalho do portal mede cerca de 7rem; o resto da altura é da conversa. */}
      <div className="h-[calc(100svh-10rem)] min-h-96 overflow-hidden rounded-lg border border-border">
        <AiAssistantPage />
      </div>
    </PortalChatArea>
  );
}
