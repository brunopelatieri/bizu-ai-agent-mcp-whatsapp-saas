import type { LucideIcon } from "lucide-react";
import {
  Bot,
  BookOpen, // módulo:knowledge
  CreditCard,
  LayoutDashboard,
  MessagesSquare,
  ScrollText,
  Settings,
  Sparkles,
  UserCog,
  Users,
} from "lucide-react";
import { ASSISTANT_NAME } from "@/components/ai-chat/labels";
import type { Permission } from "@/lib/auth/permissions";

export type AppNavItem = {
  href: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  /** Sem permissão, o item some do menu. A rota da API recusa por conta própria. */
  permission?: Permission;
  /** Só com o módulo ligado no servidor (`/api/me`). */
  module?: "agents" | "knowledge";
  /** Ponto de não lidas ao lado do rótulo (hoje só o atendimento). */
  badge?: "inbox";
  /** Só com o assistente ligado para a pessoa (`ai.chat.enabled` de `/api/me`). */
  aiChat?: boolean;
};

/** Navegação da área do tenant (`/app/**`). */
export const appMainNav: AppNavItem[] = [
  { href: "/app", label: "Visão geral", icon: LayoutDashboard, end: true },
  {
    href: "/app/atendimento",
    label: "Atendimento",
    icon: MessagesSquare,
    permission: "inbox:read",
    badge: "inbox",
  },
  {
    href: "/app/clientes",
    label: "Clientes",
    icon: Users,
    permission: "customer:read",
  },
  { href: "/app/assistente", label: ASSISTANT_NAME, icon: Sparkles, aiChat: true },
  { href: "/app/agentes", label: "Agentes", icon: Bot, permission: "agent:read", module: "agents" },
  { href: "/app/conhecimento", label: "Conhecimento", icon: BookOpen, permission: "knowledge:read", module: "knowledge" }, // módulo:knowledge
  { href: "/app/equipe", label: "Equipe", icon: UserCog },
  {
    href: "/app/assinatura",
    label: "Assinatura",
    icon: CreditCard,
    permission: "billing:read",
  },
  {
    href: "/app/auditoria",
    label: "Auditoria",
    icon: ScrollText,
    permission: "audit:read",
  },
];

export const appBottomNav: AppNavItem[] = [
  { href: "/app/configuracoes", label: "Configurações", icon: Settings },
];

export const appTitles: Record<string, string> = {
  "/app": "Visão geral",
  "/app/atendimento": "Atendimento",
  "/app/clientes": "Clientes",
  "/app/agentes": "Agentes",
  "/app/agentes/execucoes": "Execuções",
  "/app/equipe": "Equipe",
  "/app/conhecimento": "Conhecimento", // módulo:knowledge
  "/app/assinatura": "Assinatura",
  "/app/assinatura/faturas": "Faturas",
  "/app/assinatura/retorno": "Pagamento",
  "/app/auditoria": "Auditoria",
  "/app/perfil": "Perfil",
  "/app/configuracoes": "Configurações",
  "/app/configuracoes/seguranca": "Segurança",
  "/app/configuracoes/sessoes": "Sessões",
  "/app/configuracoes/etiquetas": "Etiquetas",
  "/app/configuracoes/campos": "Campos adicionais",
  "/app/configuracoes/canais": "Canais",
  "/app/configuracoes/agentes": "Agentes",
  "/app/configuracoes/assistentes": "Assistentes", // módulo:mcp
  "/app/configuracoes/suporte": "Acesso do suporte",
  "/app/assistente": ASSISTANT_NAME,
  "/app/configuracoes/ia": "IA",
};

export function appTitleFromPath(pathname: string): string {
  if (pathname.startsWith("/app/clientes/")) return "Cliente";
  if (pathname.startsWith("/app/atendimento/")) return "Atendimento";
  if (pathname.startsWith("/app/agentes/execucoes/")) return "Execução";
  if (pathname === "/app/agentes/execucoes") return "Execuções";
  if (pathname.startsWith("/app/agentes/")) return "Agente";

  if (pathname.startsWith("/app/assistente/")) return ASSISTANT_NAME;
  if (pathname.startsWith("/app/conhecimento/")) return "Conhecimento"; // módulo:knowledge

  return appTitles[pathname] ?? "Visão geral";
}
