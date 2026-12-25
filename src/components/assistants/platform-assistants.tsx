import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { useRevokeConnection } from "@/components/assistants/assistants-api";
import { ConnectionList } from "@/components/assistants/connection-list";
import { ConnectorAddress } from "@/components/assistants/my-connections";
import { TermsBlock } from "@/components/assistants/terms-block";
import { IdentityDialog } from "@/components/privacy/identity-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ApiError, apiFetch } from "@/lib/api/client";
import type { PlatformAssistantsInput, PlatformAssistantsView } from "@/lib/schemas/assistants";

/** O interruptor da conexão da plataforma, o termo e as próprias conexões. Só o proprietário vê. */
export function PlatformAssistants({ view }: { view: PlatformAssistantsView }) {
  const queryClient = useQueryClient();
  const revoke = useRevokeConnection();
  // A marca vale para a versão lida: termo novo volta desmarcado.
  const [acceptedVersion, setAcceptedVersion] = useState<string | null>(null);
  const [asking, setAsking] = useState<"password" | "off" | null>(null);
  const current = view.termsVersion === view.terms.version;
  const accepted = acceptedVersion === view.terms.version;

  const save = useMutation({
    mutationFn: (body: PlatformAssistantsInput) =>
      apiFetch<PlatformAssistantsView>("/api/admin/assistants/platform", {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    onSuccess: ({ enabled }) => {
      setAsking(null);
      toast.success(enabled ? "Conexão da plataforma ligada." : "Conexão da plataforma desligada.");
      return queryClient.invalidateQueries({ queryKey: ["admin"] });
    },
    onError: (error) => {
      toast.error(error.message);
      if (error instanceof ApiError && error.code === "TERMS_OUTDATED") {
        setAsking(null);
        void queryClient.invalidateQueries({ queryKey: ["admin"] });
      }
    },
  });

  const turnOn = (identity?: PlatformAssistantsInput["identity"]) =>
    save.mutate({
      enabled: true,
      identity,
      ...(!current && accepted && { termsVersion: view.terms.version }),
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          Conexão da plataforma: {view.enabled ? "ligada" : "desligada"}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p className="text-muted-foreground">
          Deixa você consultar esta administração por um assistente. É só consulta: ele não suspende,
          não bane, não troca plano e não vê os clientes das organizações.
        </p>
        {view.twoFactorEnabled ? null : (
          <p role="note">
            Para conectar, ative antes a verificação em duas etapas em{" "}
            <Link to="/admin/configuracoes/seguranca" className="text-primary hover:underline">
              Segurança
            </Link>
            .
          </p>
        )}

        <TermsBlock
          terms={view.terms}
          open={!current}
          accepted={current ? undefined : accepted}
          onAccept={(checked) => setAcceptedVersion(checked ? view.terms.version : null)}
        />

        <div className="flex flex-wrap gap-2">
          {view.enabled ? (
            <>
              {current ? null : (
                <Button disabled={save.isPending || !accepted} onClick={() => turnOn()}>
                  Aceitar o termo
                </Button>
              )}
              <Button variant="outline" disabled={save.isPending} onClick={() => setAsking("off")}>
                Desligar
              </Button>
            </>
          ) : (
            <Button
              disabled={save.isPending || (!current && !accepted)}
              onClick={() => setAsking("password")}
            >
              Ligar
            </Button>
          )}
        </div>

        {view.enabled ? (
          <>
            <div className="space-y-2">
              <p className="text-muted-foreground">
                No aplicativo, adicione um conector MCP com este endereço e escolha “Plataforma
                (administração)” na autorização.
              </p>
              <ConnectorAddress address={view.address} />
            </div>
            <div className="space-y-2">
              <p className="font-medium">Suas conexões da plataforma</p>
              <ConnectionList
                items={view.items}
                empty="Nenhum assistente conectado à plataforma pela sua conta."
                pending={revoke.isPending}
                onRevoke={({ id }) => revoke.mutate(`/api/admin/assistants/connections/${id}`)}
              />
            </div>
          </>
        ) : null}
      </CardContent>

      <IdentityDialog
        open={asking === "password"}
        title="Confirme que é você"
        description="Ligar a conexão da plataforma pede a sua senha."
        confirmLabel="Ligar"
        confirmVariant="default"
        needsTotp={view.twoFactorEnabled}
        pending={save.isPending}
        onCancel={() => setAsking(null)}
        onConfirm={({ password = "", totp }) => turnOn({ password, totp })}
      />
      <ConfirmDialog
        open={asking === "off"}
        title="Desligar a conexão da plataforma?"
        description="Todas as conexões da plataforma são revogadas na hora, também as de outros proprietários. Para voltar, cada um autoriza de novo."
        confirmLabel="Desligar"
        pending={save.isPending}
        onCancel={() => setAsking(null)}
        onConfirm={() => save.mutate({ enabled: false })}
      />
    </Card>
  );
}
