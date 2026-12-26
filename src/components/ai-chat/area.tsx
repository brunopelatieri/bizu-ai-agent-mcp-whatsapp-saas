import { createContext, type ReactNode, useContext, useMemo } from "react";
import { areaTexts } from "@/components/ai-chat/labels";
import type { AiChatInfo } from "@/lib/auth/types";
import { useAuth } from "@/providers/auth-provider";

/**
 * Onde o assistente está: no `/app`, na organização ativa, ou no `/admin`. As telas são as mesmas; mudam
 * o endereço da API, a chave do cache, os textos e o que não existe na administração (anexo e tela aberta).
 */

type Kind = keyof typeof areaTexts;

const KindContext = createContext<Kind>("app");

/** Posto no layout do `/admin`. Sem ele, vale o `/app`. */
export const AdminChatArea = ({ children }: { children: ReactNode }) => (
  <KindContext.Provider value="admin">{children}</KindContext.Provider>
);

const PLACES = {
  app: { api: "/api/ai", page: "/app/assistente", settings: "/app/configuracoes/ia" },
  admin: { api: "/api/admin/ai", page: "/admin/assistente", settings: "/admin/ia" },
} as const;

export type ChatArea = (typeof PLACES)[Kind] & {
  kind: Kind;
  /** A organização, ou `platform`: separa o cache e o store. */
  key: string;
  text: (typeof areaTexts)[Kind];
};

export function useChatArea(): ChatArea {
  const kind = useContext(KindContext);
  const tenantId = useAuth().tenant?.id ?? "";
  const key = kind === "admin" ? "platform" : tenantId;

  return useMemo(() => ({ kind, key, text: areaTexts[kind], ...PLACES[kind] }), [kind, key]);
}

/** O que esta pessoa pode no assistente daqui (`/api/me`). */
export function useChatInfo(): AiChatInfo | undefined {
  const kind = useContext(KindContext);
  const { ai } = useAuth();
  return kind === "admin" ? ai?.adminChat : ai?.chat;
}
