import { useState } from "react";
import { Link } from "react-router";
import { PageTitle, QueryState } from "@/components/admin/query-state";
import { Can } from "@/components/auth/can";
import { CreateBaseDialog } from "@/components/knowledge/create-base-dialog";
import { useBases } from "@/components/knowledge/knowledge-api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { KNOWLEDGE_AUDIENCE_LABELS } from "@/lib/schemas/knowledge";

/** `/app/conhecimento`: as bases da organização. */
export function KnowledgePage() {
  const bases = useBases();
  const [creating, setCreating] = useState(false);
  const data = bases.data;

  return (
    <div className="max-w-3xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <PageTitle
          title="Base de conhecimento"
          description="Documentos que o assistente e os agentes poderão consultar."
        />
        <Can resource="knowledge" action="manage">
          <Button
            disabled={!data?.limits || data.bases.length >= data.limits.bases}
            onClick={() => setCreating(true)}
          >
            Nova base
          </Button>
        </Can>
      </div>

      <QueryState {...bases}>
        {data ? (
          <>
            <p className="text-sm text-muted-foreground">
              {data.limits
                ? `${data.bases.length} de ${data.limits.bases} bases · ${data.documentsUsed} de ${data.limits.documents} documentos`
                : "O plano desta organização não inclui a base de conhecimento. O que já existe continua podendo ser lido e apagado."}
            </p>
            {data.bases.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">Nenhuma base ainda</p>
            ) : (
              <ul className="space-y-3">
                {data.bases.map((base) => (
                  <li key={base.id}>
                    <Card>
                      <CardContent className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <Link
                            to={`/app/conhecimento/${base.id}`}
                            className="font-medium text-primary hover:underline"
                          >
                            {base.name}
                          </Link>
                          <Badge variant="outline">
                            {KNOWLEDGE_AUDIENCE_LABELS[base.audience]}
                          </Badge>
                        </div>
                        {base.description ? (
                          <p className="text-sm text-muted-foreground">{base.description}</p>
                        ) : null}
                        <p className="text-xs text-muted-foreground">
                          {base.documents} {base.documents === 1 ? "documento" : "documentos"}
                          {base.flagged > 0 ? ` · ${base.flagged} com dado pessoal` : ""}
                        </p>
                      </CardContent>
                    </Card>
                  </li>
                ))}
              </ul>
            )}
          </>
        ) : null}
      </QueryState>

      <CreateBaseDialog open={creating} onClose={() => setCreating(false)} />
    </div>
  );
}
