import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Pager } from "@/components/admin/pager";
import { PageTitle, QueryState } from "@/components/admin/query-state";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { Can } from "@/components/auth/can";
import { DocumentStatus, needsConfirmation } from "@/components/knowledge/document-status";
import {
  useBase,
  useDocument,
  useKnowledgeMutation,
} from "@/components/knowledge/knowledge-api";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";

const PAGE_SIZE = 20;

/** `/app/conhecimento/:baseId/:documentId`: os trechos, o original e excluir. */
export function KnowledgeDocumentPage() {
  const { baseId = "", documentId = "" } = useParams();
  const navigate = useNavigate();
  const [page, setPage] = useState(1);
  const [deleting, setDeleting] = useState(false);
  const base = useBase(baseId);
  const detail = useDocument(documentId, page);
  const act = useKnowledgeMutation();
  const external = base.data?.base.audience === "external";
  const data = detail.data;

  return (
    <div className="max-w-3xl space-y-6">
      <Link to={`/app/conhecimento/${baseId}`} className="text-sm text-primary hover:underline">
        ← Voltar à base
      </Link>

      <QueryState {...detail}>
        {data ? (
          <>
            <PageTitle title={data.document.title} />
            <DocumentStatus document={data.document} external={external} />
            <div className="flex flex-wrap gap-2">
              <a
                href={`/api/knowledge/documents/${documentId}/file`}
                download
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                Baixar o original
              </a>
              <Can resource="knowledge" action="manage">
                {needsConfirmation(data.document, external) ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={act.isPending}
                    onClick={() =>
                      act.mutate({ path: `/documents/${documentId}/confirm-pii`, method: "POST" })
                    }
                  >
                    Liberar para clientes
                  </Button>
                ) : null}
                <Button variant="destructive" size="sm" onClick={() => setDeleting(true)}>
                  Excluir
                </Button>
              </Can>
            </div>

            {data.chunks.length === 0 ? (
              <p className="py-6 text-center text-sm text-muted-foreground">
                Ainda não há trechos preparados
              </p>
            ) : (
              <ol className="space-y-3">
                {data.chunks.map((chunk) => (
                  <li key={chunk.id}>
                    <Card>
                      <CardContent className="space-y-2 text-sm">
                        <p className="text-xs text-muted-foreground">
                          Trecho {chunk.seq + 1}
                          {chunk.meta.page ? ` · página ${chunk.meta.page}` : ""}
                          {chunk.meta.row ? ` · linha ${chunk.meta.row}` : ""}
                        </p>
                        <p className="break-words whitespace-pre-wrap">{chunk.content}</p>
                      </CardContent>
                    </Card>
                  </li>
                ))}
              </ol>
            )}
            {data.total > PAGE_SIZE ? (
              <Pager page={page} total={data.total} pageSize={PAGE_SIZE} onPage={setPage} />
            ) : null}
          </>
        ) : null}
      </QueryState>

      <ConfirmDialog
        open={deleting}
        title={`Excluir “${data?.document.title ?? ""}”?`}
        description="O arquivo e os trechos preparados são apagados. Isso não pode ser desfeito."
        confirmLabel="Excluir"
        pending={act.isPending}
        onCancel={() => setDeleting(false)}
        onConfirm={() => {
          act
            .mutateAsync({ path: `/documents/${documentId}`, method: "DELETE" })
            .then(() => navigate(`/app/conhecimento/${baseId}`))
            .catch(() => undefined);
        }}
      />
    </div>
  );
}
