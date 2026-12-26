import { createContext, type ReactNode, useContext, useMemo } from "react";
import { areaTexts } from "@/components/ai-chat/labels";
import type { AiChatInfo } from "@/lib/auth/types";
import { useAuth } from "@/providers/auth-provider";

/**
 * Onde o assistente está: no `/app`, na organização ativa, no `/admin` ou no portal do cliente. As telas
 * são as mesmas; mudam o endereço da API, a chave do cache, os textos e o que não existe em cada lugar
 * (anexo e tela aberta só no `/app`; renomear, arquivar e trocar de modelo, em todos menos no portal).
 */

type Kind = keyof typeof areaTexts;

/** O cliente do portal: outra sessão, que `useAuth` não conhece. */
type PortalPlace = { personId: string; tenantId: string };

type Place = { kind: "app" | "admin" } | ({ kind: "portal" } & PortalPlace);

const PlaceContext = createContext<Place>({ kind: "app" });

const ADMIN: Place = { kind: "admin" };

/** Posto no layout do `/admin`. Sem ele, vale o `/app`. */
export const AdminChatArea = ({ children }: { children: ReactNode }) => (
  <PlaceContext.Provider value={ADMIN}>{children}</PlaceContext.Provider>
);

/** Posto na página do portal. Quem monta já conferiu que a organização oferece o assistente. */
export function PortalChatArea({
  personId,
  tenantId,
  children,
}: PortalPlace & { children: ReactNode }) {
  const place = useMemo<Place>(() => ({ kind: "portal", personId, tenantId }), [personId, tenantId]);

  return <PlaceContext.Provider value={place}>{children}</PlaceContext.Provider>;
}

const PLACES = {
  app: { api: "/api/ai", page: "/app/assistente", settings: "/app/configuracoes/ia" },
  admin: { api: "/api/admin/ai", page: "/admin/assistente", settings: "/admin/ia" },
  portal: { api: "/api/portal/ai", page: "/portal/assistente", settings: "" },
} as const;

export type ChatArea = (typeof PLACES)[Kind] & {
  kind: Kind;
  /** A organização, `platform` ou `portal:<organização>:<pessoa>`: separa o cache e o store. */
  key: string;
  text: (typeof areaTexts)[Kind];
};

export function useChatArea(): ChatArea {
  const place = useContext(PlaceContext);
  const teamTenantId = useAuth().tenant?.id ?? "";
  const { kind } = place;
  const key =
    place.kind === "portal"
      ? // Com a pessoa: outro cliente pode entrar na mesma aba sem o anterior ter saído.
        `portal:${place.tenantId}:${place.personId}`
      : kind === "admin"
        ? "platform"
        : teamTenantId;

  return useMemo(() => ({ kind, key, text: areaTexts[kind], ...PLACES[kind] }), [kind, key]);
}

/** De quem é o que está na tela: a pessoa da equipe ou o cliente. */
export function useChatPerson(): string | undefined {
  const place = useContext(PlaceContext);
  const { user } = useAuth();
  return place.kind === "portal" ? place.personId : user?.id;
}

const PORTAL_INFO: AiChatInfo = { enabled: true, manage: false };

/** O que esta pessoa pode no assistente daqui (`/api/me`). */
export function useChatInfo(): AiChatInfo | undefined {
  const { kind } = useContext(PlaceContext);
  const { ai } = useAuth();
  if (kind === "portal") return PORTAL_INFO;
  return kind === "admin" ? ai?.adminChat : ai?.chat;
}
