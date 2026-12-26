import { useState } from "react";
import { Link, useParams } from "react-router";
import { Pager } from "@/components/admin/pager";
import { PageTitle, QueryState } from "@/components/admin/query-state";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { Can } from "@/components/auth/can";
import { AddDocument } from "@/components/knowledge/add-document";
import { BaseSettings } from "@/components/knowledge/base-settings";
import { DocumentStatus, needsConfirmation } from "@/components/knowledge/document-status";
import { FindCard } from "@/components/knowledge/find-card";
import { ReindexCard } from "@/components/knowledge/reindex-card";
import { SearchCard } from "@/components/knowledge/search-card";
import {
  useBase,
  useDocuments,
  useKnowledgeMutation,
} from "@/components/knowledge/knowledge-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { KnowledgeDocumentView } from "@/lib/schemas/knowledge";
import { useAuth } from "@/providers/auth-provider";

const PAGE_SIZE = 20;

/** `/app/conhecimento/:baseId`: os documentos da base, o envio e a configuração. */
export function KnowledgeBasePage() {
  const { baseId = "" } = useParams();
  const { permissions } = useAuth();
  const [page, setPage] = useState(1);
  const [deleting, setDeleting] = useState<KnowledgeDocumentView | null>(null);
  const detail = useBase(baseId);
  const list = useDocuments(baseId, page);
  const act = useKnowledgeMutation();
  const manage = permissions.includes("knowledge:manage");
  const external = detail.data?.base.audience === "external";

  return (
    <div className="max-w-3xl space-y-6">
      <Link to="/app/conhecimento" className="text-sm text-primary hover:underline">
        ← Todas as bases
      </Link>

      <QueryState {...detail}>
        {detail.data ? (
          <>
            <PageTitle title={detail.data.base.name} description={detail.data.base.description} />
            <Can resource="knowledge" action="manage">
              <AddDocument baseId={baseId} />
            </Can>

            <Card>
              <CardHeader>
                <CardTitle className="text-base">Documentos</CardTitle>
              </CardHeader>
              <CardContent>
                <QueryState {...list}>
                  {list.data && list.data.documents.length === 0 ? (
                    <p className="py-6 text-center text-sm text-muted-foreground">
                      Nenhum documento ainda
                    </p>
                  ) : (
                    <ul className="divide-y divide-border">
                      {list.data?.documents.map((document) => (
                        <li
                          key={document.id}
                          className="flex flex-wrap items-start justify-between gap-3 py-3"
                        >
                          <div className="min-w-0 space-y-1">
                            <Link
                              to={`/app/conhecimento/${baseId}/${document.id}`}
                              className="text-sm font-medium break-words text-primary hover:underline"
                            >
                              {document.title}
                            </Link>
                            <DocumentStatus document={document} external={external} />
                          </div>
                          {manage ? (
                            <div className="flex flex-wrap gap-2">
                              {document.status === "failed" || document.status === "pending" ? (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={act.isPending}
                                  onClick={() =>
                                    act.mutate({
                                      path: `/documents/${document.id}/retry`,
                                      method: "POST",
                                    })
                                  }
                                >
                                  Tentar de novo
                                </Button>
                              ) : null}
                              {needsConfirmation(document, external) ? (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  disabled={act.isPending}
                                  onClick={() =>
                                    act.mutate({
                                      path: `/documents/${document.id}/confirm-pii`,
                                      method: "POST",
                                    })
                                  }
                                >
                                  Liberar para clientes
                                </Button>
                              ) : null}
                              <Button variant="ghost" size="sm" onClick={() => setDeleting(document)}>
                                Excluir
                              </Button>
                            </div>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                  {list.data && list.data.total > PAGE_SIZE ? (
                    <Pager
                      page={page}
                      total={list.data.total}
                      pageSize={PAGE_SIZE}
                      onPage={setPage}
                    />
                  ) : null}
                </QueryState>
              </CardContent>
            </Card>

            <SearchCard key={baseId} baseId={baseId} external={external} />

            <Can resource="knowledge" action="manage">
              <FindCard baseId={baseId} />
              <ReindexCard key={`modelo-${baseId}`} baseId={baseId} />
              <BaseSettings key={detail.data.base.id} {...detail.data} />
            </Can>
          </>
        ) : null}
      </QueryState>

      <ConfirmDialog
        open={deleting !== null}
        title={`Excluir “${deleting?.title ?? ""}”?`}
        description="O arquivo e os trechos preparados são apagados. Isso não pode ser desfeito."
        confirmLabel="Excluir"
        pending={act.isPending}
        onCancel={() => setDeleting(null)}
        onConfirm={() => {
          if (!deleting) return;
          act
            .mutateAsync({ path: `/documents/${deleting.id}`, method: "DELETE" })
            .then(() => setDeleting(null))
            .catch(() => undefined);
        }}
      />
    </div>
  );
}
