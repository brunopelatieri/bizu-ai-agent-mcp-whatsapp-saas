import { useEffect } from "react";
import { Navigate } from "react-router";
import { AuthSpinner } from "@/components/auth/auth-shell";
import { needsPageLoad } from "@/lib/auth/next-path";

/** `<Navigate replace>` que sabe sair do roteador quando o destino é do servidor. */
export function GoTo({ to }: { to: string }) {
  const leaves = needsPageLoad(to);

  useEffect(() => {
    if (leaves) window.location.replace(to);
  }, [leaves, to]);

  return leaves ? <AuthSpinner /> : <Navigate to={to} replace />;
}
