import type { ReactNode } from "react";
import { AgentsAccess } from "@/components/agents/agents-gate";
import { useAuth } from "@/providers/auth-provider";

/** O registro traz o que a pessoa consultou: o suporte personificado não lê (A41). */
export function RunsAccess({ children }: { children: ReactNode }) {
  const { user } = useAuth();

  return (
    <AgentsAccess>
      {user?.impersonatedBy ? (
        <p className="text-sm text-muted-foreground">O suporte não lê o registro de execuções.</p>
      ) : (
        children
      )}
    </AgentsAccess>
  );
}
