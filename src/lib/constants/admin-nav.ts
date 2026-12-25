import {
  Bot, // módulo:mcp
  Building2,
  CreditCard,
  LayoutDashboard,
  MessageCircle,
  MessagesSquare,
  Receipt,
  ScrollText,
  Settings,
  ShieldCheck,
  Sparkles,
  Users,
  Webhook,
} from "lucide-react";
import type { AppNavItem } from "@/lib/constants/app-nav";

const AI_PATH = "/admin/ia";

/** Navegação da área da plataforma (`/admin/**`). Só `platform_owner` e `platform_support`. */
export const adminMainNav: AppNavItem[] = [
  { href: "/admin", label: "Visão geral", icon: LayoutDashboard, end: true },
  // Atendimento da plataforma (caixa de entrada, C6): o ponto de não lidas vem de `/api/admin/inbox/unread`.
  { href: "/admin/atendimento", label: "Atendimento", icon: MessagesSquare, badge: "inbox" },
  { href: "/admin/tenants", label: "Organizações", icon: Building2 },
  { href: "/admin/usuarios", label: "Usuários", icon: Users },
  { href: "/admin/planos", label: "Planos", icon: CreditCard },
  { href: "/admin/assinaturas", label: "Assinaturas", icon: Receipt },
  { href: "/admin/webhooks", label: "Webhooks", icon: Webhook },
  { href: "/admin/auditoria", label: "Auditoria", icon: ScrollText },
];

export const adminBottomNav: AppNavItem[] = [
  { href: AI_PATH, label: "IA", icon: Sparkles },
  { href: "/admin/assistentes", label: "Assistentes", icon: Bot }, // módulo:mcp
  { href: "/admin/configuracoes/canais", label: "Canais", icon: MessageCircle },
  { href: "/admin/configuracoes/seguranca", label: "Segurança", icon: ShieldCheck },
  { href: "/admin/configuracoes", label: "Configurações", icon: Settings, end: true },
];

/** O menu com os módulos ligados ou não (`/api/me`). A API responde 404 por conta própria. */
export const adminNav = (ai: boolean, mcp = false) => {
  const hidden = [!ai && AI_PATH, !mcp && "/admin/assistentes"];

  return {
    main: adminMainNav,
    bottom: adminBottomNav.filter(({ href }) => !hidden.includes(href)),
  };
};

const adminTitles: Record<string, string> = {
  "/admin": "Visão geral",
  "/admin/atendimento": "Atendimento",
  "/admin/tenants": "Organizações",
  "/admin/usuarios": "Usuários",
  "/admin/planos": "Planos",
  "/admin/assinaturas": "Assinaturas",
  "/admin/webhooks": "Webhooks",
  "/admin/auditoria": "Auditoria",
  [AI_PATH]: "IA",
  "/admin/assistentes": "Assistentes", // módulo:mcp
  "/admin/perfil": "Perfil",
  "/admin/configuracoes": "Configurações da plataforma",
  "/admin/configuracoes/seguranca": "Segurança",
  "/admin/configuracoes/etiquetas": "Etiquetas das organizações",
  "/admin/configuracoes/campos": "Campos das organizações",
  "/admin/configuracoes/canais": "Canais da plataforma",
};

export function adminTitleFromPath(pathname: string): string {
  if (adminTitles[pathname]) return adminTitles[pathname];
  if (pathname.startsWith("/admin/tenants/")) return "Organização";
  if (pathname.startsWith("/admin/planos/")) return "Plano";
  if (pathname.startsWith("/admin/atendimento/")) return "Atendimento";

  return "Administração";
}
