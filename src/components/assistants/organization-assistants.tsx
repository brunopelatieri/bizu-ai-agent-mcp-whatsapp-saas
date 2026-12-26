import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Pager } from "@/components/admin/pager";
import { QueryState } from "@/components/admin/query-state";
import { ConfirmDialog } from "@/components/app/confirm-dialog";
import { AssistantActivity } from "@/components/assistants/assistant-activity";
import {
  stayInRange,
  useAssistantSettings,
  useRevokeConnection,
  useTeamConnections,
} from "@/components/assistants/assistants-api";
import { ConnectionList } from "@/components/assistants/connection-list";
import { TermsBlock } from "@/components/assistants/terms-block";
import { IdentityDialog } from "@/components/privacy/identity-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { ApiError, apiFetch } from "@/lib/api/client";
import type { AssistantSettingsInput, AssistantSettingsView } from "@/lib/schemas/assistants";
import { useAuth } from "@/providers/auth-provider";

type Body = Omit<AssistantSettingsInput, "identity">;

/** Grava o teto; quando o servidor pede a senha (ligar ou ampliar), abre o diálogo e reenvia. */
function useSaveSettings() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<Body | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: (body: AssistantSettingsInput) =>
      apiFetch<AssistantSettingsView>("/api/assistants/settings", {
        method: "PUT",
        body: JSON.stringify(body),
      }),
    onSuccess: async () => {
      setPending(null);
      toast.success("Configuração salva.");
      await queryClient.invalidateQueries({ queryKey: ["assistants"] });
    },
  });

  async function send(body: Body, identity?: AssistantSettingsInput["identity"]) {
    setError(null);
    try {
      await save.mutateAsync({ ...body, identity });
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "TERMS_OUTDATED") {
        void queryClient.invalidateQueries({ queryKey: ["assistants"] });
      }
      if (failure instanceof ApiError && failure.code === "IDENTITY_REQUIRED") setPending(body);
      // Com o diálogo aberto, o texto no cartão ficaria atrás dele.
      else if (pending) toast.error((failure as Error).message);
      else setError((failure as Error).message);
    }
  }

  const dialog = (
    <IdentityDialog
      open={pending !== null}
      title="Confirme que é você"
      description="Ligar ou ampliar o que os assistentes podem fazer pede a sua senha."
      confirmLabel="Confirmar"
      confirmVariant="default"
      needsTotp={Boolean(user?.twoFactorEnabled)}
      pending={save.isPending}
      onCancel={() => setPending(null)}
      onConfirm={({ password = "", totp }) => pending && void send(pending, { password, totp })}
    />
  );

  return { send, dialog, error, pending: save.isPending };
}

function CeilingForm({ view }: { view: AssistantSettingsView }) {
  const { settings, terms, planAllows } = view;
  const { send, dialog, error, pending } = useSaveSettings();
  const [ceiling, setCeiling] = useState({
    writeEnabled: settings.writeEnabled,
    deleteEnabled: settings.deleteEnabled,
    // Só o que a tela mostra: área de módulo desligado no servidor não fica marcada escondida.
    sets: settings.sets.filter((id) => view.sets.some((set) => set.id === id)),
    personalDataEnabled: settings.personalDataEnabled,
  });
  // A marca vale para a versão lida: termo novo volta desmarcado.
  const [acceptedVersion, setAcceptedVersion] = useState<string | null>(null);
  const accepted = acceptedVersion === terms.version;
  const [confirmingOff, setConfirmingOff] = useState(false);
  const current = settings.termsVersion === terms.version;

  const change = (patch: Partial<typeof ceiling>) => setCeiling((value) => ({ ...value, ...patch }));
  const body = (enabled: boolean): Body => ({
    enabled,
    ...ceiling,
    ...(enabled && !current && accepted && { termsVersion: terms.version }),
  });

  return (
    <div className="space-y-4 text-sm">
      {planAllows ? null : (
        <p className="text-muted-foreground">
          O plano da organização não inclui assistentes: nenhuma conexão funciona até ele incluir.
        </p>
      )}

      <TermsBlock
        terms={terms}
        open={!current}
        accepted={current ? undefined : accepted}
        onAccept={(checked) => setAcceptedVersion(checked ? terms.version : null)}
      />

      <fieldset className="space-y-2">
        <legend className="mb-1 font-medium">O que os assistentes podem fazer</legend>
        <label className="flex items-start gap-2">
          <input type="checkbox" className="mt-1" checked disabled />
          Consultar
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-1"
            checked={ceiling.writeEnabled}
            onChange={(event) => change({ writeEnabled: event.target.checked })}
          />
          <span>
            Criar e editar registros
            <span className="block text-xs text-muted-foreground">
              Antes de mudar o que já existe, o assistente mostra um resumo. Confira-o antes de aceitar no
              aplicativo. Nada é enviado aos seus clientes.
            </span>
          </span>
        </label>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-1"
            checked={ceiling.deleteEnabled}
            onChange={(event) => change({ deleteEnabled: event.target.checked })}
          />
          <span>
            Pedir exclusão
            <span className="block text-xs text-muted-foreground">
              A exclusão sempre espera a aprovação de uma pessoa no Bizu.
            </span>
          </span>
        </label>
      </fieldset>

      <fieldset className="space-y-2">
        <legend className="mb-1 font-medium">Dados de clientes e áreas</legend>
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-1"
            checked={ceiling.personalDataEnabled}
            onChange={(event) =>
              change({
                personalDataEnabled: event.target.checked,
                // Sem o interruptor, área com dado de cliente não fica marcada escondida.
                sets: event.target.checked
                  ? ceiling.sets
                  : ceiling.sets.filter(
                      (id) => !view.sets.some((set) => set.id === id && set.personalData),
                    ),
              })
            }
          />
          <span>
            Liberar dados de clientes
            <span className="block text-xs text-muted-foreground">
              Cadastro e conversas podem ser enviados à empresa do assistente.
            </span>
          </span>
        </label>
        {view.sets.map((set) => (
          <label key={set.id} className="flex items-center gap-2">
            <input
              type="checkbox"
              disabled={set.personalData && !ceiling.personalDataEnabled}
              checked={ceiling.sets.includes(set.id)}
              onChange={(event) =>
                change({
                  sets: event.target.checked
                    ? [...ceiling.sets, set.id]
                    : ceiling.sets.filter((id) => id !== set.id),
                })
              }
            />
            {set.label}
            {set.personalData ? (
              <span className="text-xs text-muted-foreground">(contém dados de clientes)</span>
            ) : null}
          </label>
        ))}
      </fieldset>

      <div className="flex flex-wrap gap-2">
        {settings.enabled ? (
          <>
            <Button disabled={pending || (!current && !accepted)} onClick={() => void send(body(true))}>
              Salvar
            </Button>
            <Button variant="outline" disabled={pending} onClick={() => setConfirmingOff(true)}>
              Desligar assistentes
            </Button>
          </>
        ) : (
          <Button
            disabled={pending || !planAllows || (!current && !accepted)}
            onClick={() => void send(body(true))}
          >
            Ligar assistentes
          </Button>
        )}
      </div>

      {error ? (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      ) : null}
      {dialog}
      <ConfirmDialog
        open={confirmingOff}
        title="Desligar os assistentes?"
        description="Todas as conexões da organização são revogadas na hora. Para voltar, cada pessoa autoriza de novo."
        confirmLabel="Desligar"
        pending={pending}
        onCancel={() => setConfirmingOff(false)}
        onConfirm={() => {
          setConfirmingOff(false);
          // Manda o teto gravado: uma caixa marcada e não salva viraria "ampliar" e travaria o corte.
          void send({
            enabled: false,
            writeEnabled: settings.writeEnabled,
            deleteEnabled: settings.deleteEnabled,
            sets: settings.sets,
            personalDataEnabled: settings.personalDataEnabled,
          });
        }}
      />
    </div>
  );
}

type Filter = { id: string; label: string } | null;

function TeamConnections({ onActivity }: { onActivity: (filter: Filter) => void }) {
  const [page, setPage] = useState(1);
  const list = useTeamConnections(page);
  const revoke = useRevokeConnection();
  stayInRange(list.data, page, setPage);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Conexões da equipe</CardTitle>
      </CardHeader>
      <CardContent>
        <QueryState {...list}>
          {list.data ? (
            <>
              <ConnectionList
                items={list.data.items}
                empty="Ninguém da organização conectou um assistente."
                pending={revoke.isPending}
                onRevoke={({ id }) => revoke.mutate(`/api/assistants/connections/${id}`)}
                onActivity={({ id, appName, personName }) =>
                  onActivity({ id, label: [appName, personName].filter(Boolean).join(", de ") })
                }
              />
              {list.data.total > list.data.pageSize ? (
                <Pager
                  page={page}
                  total={list.data.total}
                  pageSize={list.data.pageSize}
                  onPage={setPage}
                />
              ) : null}
            </>
          ) : null}
        </QueryState>
      </CardContent>
    </Card>
  );
}

/** A atividade da organização, ou a de uma conexão escolhida na lista acima. */
function Activity({ filter, onClear }: { filter: Filter; onClear: () => void }) {
  const top = useRef<HTMLDivElement>(null);

  // A lista fica acima: sem rolar, o clique em "Ver atividade" parece não fazer nada.
  useEffect(() => {
    if (filter) top.current?.scrollIntoView({ behavior: "smooth", block: "start" });
  }, [filter]);

  return (
    <div ref={top} className="space-y-2">
      {filter ? (
        <p className="text-sm text-muted-foreground">
          Mostrando só a conexão {filter.label}.{" "}
          <Button variant="link" size="sm" className="h-auto p-0" onClick={onClear}>
            Ver todas
          </Button>
        </p>
      ) : null}
      <AssistantActivity key={filter?.id ?? "todas"} connectionId={filter?.id} />
    </div>
  );
}

/** Seção de quem tem `assistant:manage`: o teto, as conexões de todos e a atividade. */
export function OrganizationAssistants() {
  const view = useAssistantSettings();
  const enabled = view.data?.settings.enabled;
  const [filter, setFilter] = useState<Filter>(null);

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle className="text-base">
            {enabled === undefined
              ? "Organização"
              : `Organização: assistentes ${enabled ? "ligados" : "desligados"}`}
          </CardTitle>
        </CardHeader>
        <CardContent>
          <QueryState {...view}>
            {/* A chave refaz o formulário quando o teto muda no servidor. */}
            {view.data ? (
              <CeilingForm key={JSON.stringify(view.data.settings)} view={view.data} />
            ) : null}
          </QueryState>
        </CardContent>
      </Card>
      <TeamConnections onActivity={setFilter} />
      <Activity filter={filter} onClear={() => setFilter(null)} />
    </>
  );
}
