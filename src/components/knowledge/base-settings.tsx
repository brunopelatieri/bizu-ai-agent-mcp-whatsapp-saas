import { useState } from "react";
import { useNavigate } from "react-router";
import { Field } from "@/components/admin/field";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { type BaseDetail, useKnowledgeMutation } from "@/components/knowledge/knowledge-api";
import { IdentityDialog, type IdentityValues } from "@/components/privacy/identity-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  KNOWLEDGE_AUDIENCE_LABELS,
  KNOWLEDGE_DESCRIPTION_MAX,
  KNOWLEDGE_NAME_MAX,
} from "@/lib/schemas/knowledge";
import { useAuth } from "@/providers/auth-provider";

/** Nome, descrição, com quem a base pode ser usada e exclusão. Só para `knowledge:manage`. */
export function BaseSettings({ base, flaggedDocuments }: BaseDetail) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const save = useKnowledgeMutation("Base atualizada.");
  const remove = useKnowledgeMutation("Base excluída.");
  const [name, setName] = useState(base.name);
  const [description, setDescription] = useState(base.description);
  const [opening, setOpening] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const external = base.audience === "external";
  const path = `/bases/${base.id}`;

  const patch = (body: Record<string, unknown>) =>
    save.mutateAsync({ path, method: "PATCH", body }).catch(() => undefined);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Configuração da base</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <Field label="Nome">
          {(id) => (
            <Input
              id={id}
              value={name}
              maxLength={KNOWLEDGE_NAME_MAX}
              onChange={(event) => setName(event.target.value)}
            />
          )}
        </Field>
        <Field label="Descrição">
          {(id) => (
            <Textarea
              id={id}
              value={description}
              maxLength={KNOWLEDGE_DESCRIPTION_MAX}
              onChange={(event) => setDescription(event.target.value)}
            />
          )}
        </Field>
        <Button
          disabled={save.isPending || !name.trim()}
          onClick={() => void patch({ name, description })}
        >
          Salvar
        </Button>

        <div className="space-y-2 border-t border-border pt-4 text-sm">
          <p>
            Uso desta base: <strong>{KNOWLEDGE_AUDIENCE_LABELS[base.audience]}</strong>
          </p>
          <Button
            variant="outline"
            disabled={save.isPending}
            onClick={() => (external ? void patch({ audience: "internal" }) : setOpening(true))}
          >
            {external ? "Restringir à equipe" : "Permitir responder a clientes"}
          </Button>
        </div>

        <div className="border-t border-border pt-4">
          <Button variant="destructive" onClick={() => setDeleting(true)}>
            Excluir base
          </Button>
        </div>
      </CardContent>

      <IdentityDialog
        open={opening}
        title="Permitir que a base responda a clientes?"
        description={
          <>
            Tudo nesta base pode ser lido por quem escrever ao número.
            {flaggedDocuments.length > 0 ? (
              <>
                {" "}
                Estes documentos têm sinal de dado pessoal e ficam de fora até você confirmar cada
                um: {flaggedDocuments.map((document) => document.title).join(", ")}.
              </>
            ) : null}
          </>
        }
        confirmLabel="Permitir"
        confirmVariant="default"
        needsTotp={user?.twoFactorEnabled ?? false}
        pending={save.isPending}
        onCancel={() => setOpening(false)}
        onConfirm={(identity: IdentityValues) => {
          save
            .mutateAsync({ path, method: "PATCH", body: { audience: "external", identity } })
            .then(() => setOpening(false))
            .catch(() => undefined);
        }}
      />

      <ConfirmDialog
        open={deleting}
        title={`Excluir a base “${base.name}”?`}
        description="Os documentos, os arquivos e os trechos preparados são apagados. Isso não pode ser desfeito."
        confirmLabel="Excluir"
        pending={remove.isPending}
        onCancel={() => setDeleting(false)}
        onConfirm={() => {
          remove
            .mutateAsync({ path, method: "DELETE" })
            .then(() => navigate("/app/conhecimento"))
            .catch(() => undefined);
        }}
      />
    </Card>
  );
}
