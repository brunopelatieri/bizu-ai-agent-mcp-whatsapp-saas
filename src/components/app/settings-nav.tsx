import type { ReactNode } from "react";
import { NavLink } from "react-router";
import { ApprovalsBadge } from "@/components/assistants/approvals-badge"; // módulo:mcp
import { useCan } from "@/components/auth/can";
import { useAuth } from "@/providers/auth-provider";
import { cn } from "@/lib/utils";

/** Abas de `/app/configuracoes`. Suporte é do owner: a API recusa os demais. */
export function SettingsNav() {
  const can = useCan();
  const { agentsModule, ai } = useAuth();
  const { mcpModule } = useAuth(); // módulo:mcp

  const items: { to: string; label: string; show: boolean; end?: boolean; badge?: ReactNode }[] = [
    { to: "/app/configuracoes", label: "Geral", end: true, show: true },
    { to: "/app/configuracoes/seguranca", label: "Segurança", show: true },
    { to: "/app/configuracoes/sessoes", label: "Sessões", show: true },
    { to: "/app/configuracoes/etiquetas", label: "Etiquetas", show: can("tag", "manage") },
    { to: "/app/configuracoes/campos", label: "Campos", show: can("custom_field", "manage") },
    { to: "/app/configuracoes/canais", label: "Canais", show: can("channel", "read") },
    { to: "/app/configuracoes/agentes", label: "Agentes", show: agentsModule && can("agent", "read") },
    { to: "/app/configuracoes/assistentes", label: "Assistentes", show: mcpModule && (can("assistant", "connect") || can("assistant", "manage")), badge: <ApprovalsBadge /> }, // módulo:mcp
    { to: "/app/configuracoes/privacidade", label: "Privacidade", show: true },
    {
      to: "/app/configuracoes/suporte",
      label: "Suporte",
      show: can("support", "grant"),
    },
    { to: "/app/configuracoes/ia", label: "IA", show: Boolean(ai?.chat?.manage) },
  ];

  return (
    <nav aria-label="Configurações" className="flex flex-wrap gap-1 border-b border-border">
      {items
        .filter(({ show }) => show)
        .map(({ to, label, end, badge }) => (
          <NavLink
            key={to}
            to={to}
            end={end}
            className={({ isActive }) =>
              cn(
                "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm",
                isActive
                  ? "border-primary font-medium text-foreground"
                  : "border-transparent text-muted-foreground hover:text-foreground",
              )
            }
          >
            {label}
            {badge}
          </NavLink>
        ))}
    </nav>
  );
}
