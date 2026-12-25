import { useState } from "react";
import { toast } from "sonner";
import { QueryState } from "@/components/admin/query-state";
import {
  useAgentMutation,
  useAgentSettings,
  useAgentUsage,
} from "@/components/agents/agents-api";
import { useWriteBlock } from "@/components/agents/agents-gate";
import { useCan } from "@/components/auth/can";
import { IdentityDialog } from "@/components/privacy/identity-dialog";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError } from "@/lib/api/client";
import { isOwner } from "@/lib/auth/permissions";
import type { AgentSettingsView } from "@/lib/schemas/agent";
import { useAuth } from "@/providers/auth-provider";

type Patch = Record<string, unknown>;

/** Grava o teto; se o servidor pedir a senha (ligar ou ampliar), abre o diálogo e reenvia. */
function useSaveSettings() {
  const { user } = useAuth();
  const save = useAgentMutation<AgentSettingsView>({ silent: true });
  const [pending, setPending] = useState<Patch | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function send(body: Patch) {
    setError(null);
    try {
      await save.mutateAsync({ path: "/api/agents/settings", method: "PUT", body });
      setPending(null);
      return true;
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === "IDENTITY_REQUIRED") setPending(body);
      // Com o diálogo aberto, o texto no cartão ficaria atrás dele.
      else if (pending) toast.error((failure as Error).message);
      else setError((failure as Error).message);
      return false;
    }
  }

  const dialog = (
    <IdentityDialog
      open={pending !== null}
      title="Confirme que é você"
      description="Ligar ou ampliar o que os agentes podem fazer pede a sua senha."
      confirmLabel="Confirmar"
      confirmVariant="default"
      needsTotp={Boolean(user?.twoFactorEnabled)}
      pending={save.isPending}
      onCancel={() => setPending(null)}
      onConfirm={(identity) => void send({ ...pending, identity })}
    />
  );

  return { send, dialog, error, pending: save.isPending };
}

function TermsCard({ view }: { view: AgentSettingsView }) {
  const { send, dialog, error, pending } = useSaveSettings();
  const disable = useAgentMutation({ success: "Agentes desligados." });
  const [accepted, setAccepted] = useState(false);
  const { tenant } = useAuth();
  const owner = isOwner(tenant?.role ?? "");
  const blocked = useWriteBlock();
  const current = view.settings.terms?.version === view.terms.version;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">
          {view.settings.enabled ? "Agentes ligados" : "Agentes desligados"}
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <details open={!current}>
          <summary className="cursor-pointer font-medium">{view.terms.title}</summary>
          <div className="mt-2 space-y-2 text-muted-foreground">
            {view.terms.paragraphs.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </div>
        </details>

        {owner && !view.settings.enabled ? (
          <>
            {current ? null : (
              <label className="flex cursor-pointer items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={accepted}
                  onChange={(event) => setAccepted(event.target.checked)}
                />
                Li e aceito o termo
              </label>
            )}
            <Button
              disabled={pending || Boolean(blocked) || (!current && !accepted)}
              onClick={() =>
                void send({
                  enabled: true,
                  ...(current ? {} : { acceptTermsVersion: view.terms.version }),
                })
              }
            >
              Ligar agentes
            </Button>
          </>
        ) : null}

        {owner && view.settings.enabled ? (
          <Button
            variant="destructive"
            disabled={disable.isPending}
            onClick={() => disable.mutate({ path: "/api/agents/settings/disable", method: "POST" })}
          >
            Desligar tudo
          </Button>
        ) : null}

        {owner ? null : (
          <p className="text-muted-foreground">Só o proprietário muda esta configuração.</p>
        )}
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        {dialog}
      </CardContent>
    </Card>
  );
}

const SWITCHES = [
  ["writeEnabled", "Criar e editar registros", "Sem isso, os agentes só leem."],
  ["deleteEnabled", "Pedir exclusão", "A exclusão sempre espera a aprovação de uma pessoa."],
  [
    "personalDataEnabled",
    "Usar dados pessoais de clientes",
    "Cadastro e conversas vão ao provedor de IA.",
  ],
] as const;

const PLAN_SWITCHES = [
  ["automationEnabled", "automation", "Gatilhos sem pessoa", "Por horário ou evento."],
  ["autoReplyEnabled", "autoReply", "Resposta automática", "Respostas a clientes, sem pessoa."],
] as const;

function CeilingCard({ view }: { view: AgentSettingsView }) {
  const { send, dialog, error, pending } = useSaveSettings();
  const { tenant } = useAuth();
  const blocked = useWriteBlock();
  const editable = isOwner(tenant?.role ?? "") && !blocked;
  const { settings } = view;
  const [toolSets, setToolSets] = useState(settings.toolSets);
  const [switches, setSwitches] = useState({
    writeEnabled: settings.writeEnabled,
    deleteEnabled: settings.deleteEnabled,
    personalDataEnabled: settings.personalDataEnabled,
    automationEnabled: settings.automationEnabled,
    autoReplyEnabled: settings.autoReplyEnabled,
  });
  const [budget, setBudget] = useState(
    settings.monthlyBudgetMicroUsd === null ? "" : String(settings.monthlyBudgetMicroUsd / 1e6),
  );
  const budgetValue = budget.trim() === "" ? null : Number(budget.replace(",", "."));
  const budgetValid = budgetValue === null || (Number.isFinite(budgetValue) && budgetValue >= 0);
  const rows = [
    ...SWITCHES,
    ...PLAN_SWITCHES.filter(([, feature]) => view.features[feature]).map(
      ([key, , label, hint]) => [key, label, hint] as const,
    ),
  ];

  function save() {
    void send({
      toolSets,
      ...switches,
      monthlyBudgetMicroUsd: budgetValue === null ? null : Math.round(budgetValue * 1e6),
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Teto da organização</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p className="text-muted-foreground">
          Nenhum agente passa daqui, e ninguém ganha permissão nova por usar um agente.
        </p>
        <fieldset disabled={!editable} className="space-y-2">
          <legend className="mb-1 font-medium">Conjuntos de ferramentas</legend>
          {view.toolSets.map((set) => (
            <label key={set.id} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={set.id === "basico" || toolSets.includes(set.id)}
                disabled={set.id === "basico"}
                onChange={(event) =>
                  setToolSets((value) =>
                    event.target.checked
                      ? [...value, set.id]
                      : value.filter((item) => item !== set.id),
                  )
                }
              />
              {set.label}
              {set.personalData ? (
                <span className="text-xs text-muted-foreground">(dado pessoal)</span>
              ) : null}
            </label>
          ))}
        </fieldset>

        <fieldset disabled={!editable} className="space-y-2">
          <legend className="mb-1 font-medium">O que os agentes podem fazer</legend>
          {rows.map(([key, label, hint]) => (
            <label key={key} className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1"
                checked={switches[key]}
                onChange={(event) =>
                  setSwitches((value) => ({ ...value, [key]: event.target.checked }))
                }
              />
              <span>
                {label}
                <span className="block text-xs text-muted-foreground">{hint}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <div className="grid max-w-xs gap-1.5">
          <Label htmlFor="agent-budget">Teto de gasto por mês (US$)</Label>
          <Input
            id="agent-budget"
            inputMode="decimal"
            disabled={!editable}
            value={budget}
            placeholder="Sem teto próprio"
            onChange={(event) => setBudget(event.target.value)}
          />
        </div>

        {editable ? (
          <Button disabled={pending || !budgetValid} onClick={save}>
            Salvar teto
          </Button>
        ) : null}
        {error ? (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        ) : null}
        {dialog}
      </CardContent>
    </Card>
  );
}

function UsageCard() {
  const usage = useAgentUsage(true);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Uso do plano</CardTitle>
      </CardHeader>
      <CardContent className="text-sm">
        <QueryState {...usage}>
          <ul className="space-y-1">
            <li>
              Agentes: {usage.data?.agents.used} de {usage.data?.agents.limit}
            </li>
            <li>
              Execuções no mês ({usage.data?.period}): {usage.data?.runs.used} de{" "}
              {usage.data?.runs.limit}
            </li>
          </ul>
        </QueryState>
      </CardContent>
    </Card>
  );
}

export function AgentSettingsPanel() {
  const view = useAgentSettings();
  const can = useCan();

  return (
    <QueryState {...view}>
      {view.data ? (
        <div className="space-y-4">
          {view.data.features.agents ? null : (
            <p className="text-sm text-muted-foreground">
              Seu plano não inclui agentes: dá para ligar e ajustar, mas eles não funcionam até o
              plano incluir.
            </p>
          )}
          <TermsCard view={view.data} />
          {/* A chave refaz o formulário quando o teto muda no servidor. */}
          <CeilingCard key={JSON.stringify(view.data.settings)} view={view.data} />
          {view.data.settings.enabled && view.data.features.agents && can("agent", "manage") ? (
            <UsageCard />
          ) : null}
        </div>
      ) : null}
    </QueryState>
  );
}
