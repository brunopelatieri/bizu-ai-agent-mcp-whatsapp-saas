import {
  Bot, // módulo:mcp
  BotMessageSquare,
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
import { ASSISTANT_NAME } from "@/components/ai-chat/labels";
import type { AppNavItem } from "@/lib/constants/app-nav";

const AI_PATH = "/admin/ia";
const ASSISTANT_PATH = "/admin/assistente";

/** Só o do chat: `/admin/assistentes` é a tela das conexões. */
export const isAssistantPath = (pathname: string) =>
  pathname === ASSISTANT_PATH || pathname.startsWith(`${ASSISTANT_PATH}/`);

/** Navegação da área da plataforma (`/admin/**`). Só `platform_owner` e `platform_support`. */
export const adminMainNav: AppNavItem[] = [
  { href: "/admin", label: "Visão geral", icon: LayoutDashboard, end: true },
  // Atendimento da plataforma (caixa de entrada, C6): o ponto de não lidas vem de `/api/admin/inbox/unread`.
  { href: "/admin/atendimento", label: "Atendimento", icon: MessagesSquare, badge: "inbox" },
  { href: ASSISTANT_PATH, label: ASSISTANT_NAME, icon: BotMessageSquare },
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
export const adminNav = ({ ai, mcp, chat }: { ai: boolean; mcp: boolean; chat: boolean }) => {
  const hidden = [!ai && AI_PATH, !mcp && "/admin/assistentes", !chat && ASSISTANT_PATH];
  const shown = ({ href }: AppNavItem) => !hidden.includes(href);

  return { main: adminMainNav.filter(shown), bottom: adminBottomNav.filter(shown) };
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
  [ASSISTANT_PATH]: ASSISTANT_NAME,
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
  if (isAssistantPath(pathname)) return ASSISTANT_NAME;
  if (pathname.startsWith("/admin/tenants/")) return "Organização";
  if (pathname.startsWith("/admin/planos/")) return "Plano";
  if (pathname.startsWith("/admin/atendimento/")) return "Atendimento";

  return "Administração";
}
