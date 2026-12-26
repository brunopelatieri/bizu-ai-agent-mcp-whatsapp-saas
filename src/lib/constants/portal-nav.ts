import type { LucideIcon } from "lucide-react";
import { Home, Receipt, Sparkles, UserRound } from "lucide-react";
import { ASSISTANT_NAME } from "@/components/ai-chat/labels";

type PortalNavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  /** Só quando a organização oferece o assistente (`ai.enabled` de `/api/portal/me`). */
  aiChat?: boolean;
};

/** Navegação do cliente (`/portal/**`). */
export const portalNav: PortalNavItem[] = [
  { href: "/portal", label: "Início", icon: Home, end: true },
  { href: "/portal/conta", label: "Minha conta", icon: UserRound },
  { href: "/portal/faturas", label: "Faturas", icon: Receipt },
  { href: "/portal/assistente", label: ASSISTANT_NAME, icon: Sparkles, aiChat: true },
];
