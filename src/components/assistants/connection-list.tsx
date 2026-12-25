import { useState } from "react";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { Button } from "@/components/ui/button";
import { ASSISTANT_SET_LABELS, type AssistantConnection } from "@/lib/schemas/assistants";

const formatDate = (iso: string) => new Date(iso).toLocaleDateString("pt-BR");

const canDo = (connection: AssistantConnection) =>
  [
    "Consultar",
    connection.canWrite && "Criar e editar",
    connection.canRequestDelete && "Pedir exclusão",
  ]
    .filter(Boolean)
    .join(", ");

const SET_LABELS: Record<AssistantConnection["sets"][number], string> = {
  ...ASSISTANT_SET_LABELS,
  basico: "Básico",
  plataforma: "Administração da plataforma",
};

const areas = (connection: AssistantConnection) =>
  connection.sets.map((set) => SET_LABELS[set]).join(", ");

type Row = AssistantConnection & { personName?: string; tenantName?: string };

/** As conexões ativas, com o que vale agora. Sem `onRevoke`, a lista é só de leitura. */
export function ConnectionList({
  items,
  empty,
  onRevoke,
  onActivity,
  pending = false,
}: {
  items: Row[];
  empty: string;
  onRevoke?: (connection: Row) => void;
  onActivity?: (connection: Row) => void;
  pending?: boolean;
}) {
  const [target, setTarget] = useState<Row | null>(null);

  if (items.length === 0) return <p className="text-sm text-muted-foreground">{empty}</p>;

  return (
    <>
      <ul className="divide-y divide-border">
        {items.map((connection) => (
          <li
            key={connection.id}
            className="flex flex-wrap items-start justify-between gap-3 py-3 first:pt-0 last:pb-0"
          >
            <div className="min-w-0 space-y-0.5 text-sm">
              <p className="font-medium text-foreground">
                {connection.appName}{" "}
                <span className="font-normal text-muted-foreground">({connection.appHost})</span>
              </p>
              {connection.personName || connection.tenantName ? (
                <p>
                  {[connection.personName, connection.tenantName].filter(Boolean).join(" · ")}
                </p>
              ) : null}
              <p className="text-muted-foreground">
                {canDo(connection)}. Áreas: {areas(connection)}.
              </p>
              <p className="text-muted-foreground">
                Autorizada em {formatDate(connection.createdAt)}.{" "}
                {connection.lastUsedAt
                  ? `Último uso em ${formatDate(connection.lastUsedAt)}.`
                  : "Ainda sem uso."}
              </p>
            </div>
            <div className="flex gap-2">
              {onActivity ? (
                <Button variant="ghost" size="sm" onClick={() => onActivity(connection)}>
                  Ver atividade
                </Button>
              ) : null}
              {onRevoke ? (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={pending}
                  onClick={() => setTarget(connection)}
                >
                  Revogar
                </Button>
              ) : null}
            </div>
          </li>
        ))}
      </ul>

      <ConfirmDialog
        open={target !== null}
        title="Revogar esta conexão?"
        description={
          target
            ? `${target.appName}${target.personName ? `, de ${target.personName},` : ""} perde o acesso na próxima chamada. Para voltar, é preciso autorizar de novo.`
            : ""
        }
        confirmLabel="Revogar"
        pending={pending}
        onCancel={() => setTarget(null)}
        onConfirm={() => {
          if (target) onRevoke?.(target);
          setTarget(null);
        }}
      />
    </>
  );
}
