import { QueryState } from "@/components/admin/query-state";
import { useApprovals, useDecideApproval } from "@/components/assistants/assistants-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { AssistantApproval } from "@/lib/schemas/assistants";

const timeOf = (iso: string) =>
  new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

const CANNOT_APPROVE: Record<Exclude<AssistantApproval["record"]["kind"], "ready">, string> = {
  changed:
    "O registro mudou depois do pedido. Peça de novo ao assistente ou exclua pela tela do cadastro.",
  missing: "O registro não existe mais.",
  unreadable: "Não foi possível ler o registro agora. Tente de novo em instantes.",
};

export function ApprovalItem({
  approval,
  pending,
  onDecide,
}: {
  approval: AssistantApproval;
  pending: boolean;
  onDecide: (decision: "approve" | "refuse") => void;
}) {
  const { record } = approval;
  const ready = record.kind === "ready";

  return (
    <li className="space-y-3 py-4 first:pt-0 last:pb-0">
      <div className="space-y-1 text-sm">
        <p className="font-medium break-words text-foreground">
          {approval.action}
          {ready ? ` “${record.label}”` : null}
        </p>
        <p className="text-muted-foreground">
          Pedido por {approval.appName} às {timeOf(approval.requestedAt)}. Vence às{" "}
          {timeOf(approval.expiresAt)}.
        </p>
        {ready ? (
          record.impact.map((line) => <p key={line}>{line}</p>)
        ) : (
          <p role="status">{CANNOT_APPROVE[record.kind]}</p>
        )}
      </div>
      <div className="flex gap-2">
        {ready ? (
          <Button
            variant="destructive"
            size="sm"
            disabled={pending}
            aria-label={`${approval.action} ${record.label}`}
            onClick={() => onDecide("approve")}
          >
            Excluir
          </Button>
        ) : null}
        <Button variant="outline" size="sm" disabled={pending} onClick={() => onDecide("refuse")}>
          Recusar
        </Button>
      </div>
    </li>
  );
}

/**
 * Os pedidos de exclusão dos assistentes desta pessoa, com o registro lido agora. Um clique decide um
 * pedido: não existe "aprovar todos", e enquanto um é decidido os outros esperam.
 */
export function Approvals() {
  const list = useApprovals();
  const decide = useDecideApproval();
  const items = list.data?.items ?? [];

  return (
    <Card id="aprovacoes">
      <CardHeader>
        <CardTitle className="text-base">Aprovações</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-muted-foreground">
          Um assistente não exclui nada: ele pede, e só você decide. Leia o registro antes de excluir.
        </p>
        <QueryState {...list}>
          {items.length === 0 ? (
            <p className="text-sm text-muted-foreground">Nenhum pedido de exclusão esperando você.</p>
          ) : (
            <ul className="divide-y divide-border">
              {items.map((approval) => (
                <ApprovalItem
                  key={approval.id}
                  approval={approval}
                  pending={decide.isPending}
                  onDecide={(decision) => decide.mutate({ id: approval.id, decision })}
                />
              ))}
            </ul>
          )}
        </QueryState>
      </CardContent>
    </Card>
  );
}
