import type { ReactNode } from "react";
import { Link } from "react-router";
import { useCan } from "@/components/auth/can";
import { Card, CardContent } from "@/components/ui/card";
import { ApiError } from "@/lib/api/client";
import { useAuth } from "@/providers/auth-provider";

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardContent className="space-y-1 py-2 text-sm">
        <p className="font-medium text-foreground">{title}</p>
        <p className="text-muted-foreground">{children}</p>
      </CardContent>
    </Card>
  );
}

/** Módulo desligado no servidor ou sem a permissão: a tela diz, em vez de mostrar um erro cru. */
export function AgentsAccess({ children }: { children: ReactNode }) {
  const { agentsModule } = useAuth();
  const can = useCan();

  if (!agentsModule) {
    return <Notice title="Agentes indisponíveis">Os agentes não estão ligados neste servidor.</Notice>;
  }
  if (!can("agent", "read")) {
    return <Notice title="Sem acesso">Você não tem permissão para ver os agentes.</Notice>;
  }

  return children;
}

/** A recusa tem um próximo passo que a tela sabe mostrar? */
export const isAgentsBlock = (error: unknown) =>
  error instanceof ApiError &&
  (error.code === "FEATURE_NOT_IN_PLAN" || error.code === "AGENTS_DISABLED");

/** Os dois estados que a API responde com 403 e que têm um próximo passo. `null`: outro erro. */
export function AgentsBlocked({ error }: { error: unknown }) {
  const can = useCan();
  const code = error instanceof ApiError ? error.code : undefined;

  if (code === "FEATURE_NOT_IN_PLAN") {
    return (
      <Notice title="Seu plano não inclui agentes">
        {can("billing", "read") ? (
          <Link to="/app/assinatura" className="text-primary hover:underline">
            Ver os planos
          </Link>
        ) : (
          "Fale com quem administra a assinatura."
        )}
      </Notice>
    );
  }
  if (code === "AGENTS_DISABLED") {
    return (
      <Notice title="Os agentes estão desligados nesta organização">
        O proprietário liga em{" "}
        <Link to="/app/configuracoes/agentes" className="text-primary hover:underline">
          Configurações › Agentes
        </Link>
        .
      </Notice>
    );
  }

  return null;
}

/** Somente leitura por inadimplência ou acesso do suporte: os botões de escrita somem. */
export function useWriteBlock() {
  const { user, billing } = useAuth();

  if (user?.impersonatedBy) return "O suporte vê os agentes, mas não altera.";
  if (billing?.state === "read_only") {
    return "A organização está em somente leitura: dá para arquivar, excluir e desligar, mas não editar.";
  }

  return null;
}
