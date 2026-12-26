import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { Link } from "react-router";
import { toast } from "sonner";
import { QueryState } from "@/components/admin/query-state";
import { labels } from "@/components/ai-chat/labels";
import { aiKeys } from "@/components/ai-chat/queries";
import { ActivityCard } from "@/components/ai-chat/settings/activity-card";
import { EnableDialog } from "@/components/ai-chat/settings/enable-dialog";
import { KeysCard, RefusedKeyNotice } from "@/components/ai-chat/settings/keys-card";
import { settingsLabels as text } from "@/components/ai-chat/settings/labels";
import { PortalCard } from "@/components/ai-chat/settings/portal-card";
import { ReachCard } from "@/components/ai-chat/settings/reach-card";
import { UsageCard } from "@/components/ai-chat/settings/usage-card";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, apiFetch } from "@/lib/api/client";
import {
  AI_INSTRUCTIONS_MAX,
  type AiSettings,
  aiSettingsFieldsSchema,
  type UpdateAiSettings,
} from "@/lib/schemas/ai-chat";
import { useAuth } from "@/providers/auth-provider";

const formSchema = aiSettingsFieldsSchema.pick({
  modelChoiceEnabled: true,
  defaultModelId: true,
  instructions: true,
});
type FormValues = Pick<AiSettings, "modelChoiceEnabled" | "defaultModelId" | "instructions">;

/** Manda só o que mudou. */
function PreferencesForm({
  settings,
  readOnly,
  pending,
  onSave,
}: {
  settings: AiSettings;
  readOnly: boolean;
  pending: boolean;
  onSave: (changes: UpdateAiSettings) => void;
}) {
  const { register, handleSubmit, control, setValue, formState } = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    values: {
      modelChoiceEnabled: settings.modelChoiceEnabled,
      defaultModelId: settings.defaultModelId,
      instructions: settings.instructions,
    },
  });
  const [modelId, instructions] = useWatch({ control, name: ["defaultModelId", "instructions"] });
  const { dirtyFields, errors, isDirty } = formState;
  const disabled = readOnly || !settings.featureInPlan;

  const submit = handleSubmit((values) =>
    onSave(Object.fromEntries(Object.entries(values).filter(([key]) => key in dirtyFields))),
  );

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{text.modelTitle}</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-4">
          <div className="grid gap-1.5">
            <Label htmlFor="ai-default-model">{text.defaultModel}</Label>
            <select
              id="ai-default-model"
              disabled={disabled}
              value={modelId ?? ""}
              onChange={(event) => setValue("defaultModelId", event.target.value || null, { shouldDirty: true })}
              className="h-9 rounded-lg border border-input bg-background px-2"
            >
              <option value="">{text.platformDefault}</option>
              {modelId && !settings.models.some(({ id }) => id === modelId) ? (
                <option value={modelId} disabled>
                  {labels.modelMissing}
                </option>
              ) : null}
              {settings.models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </select>
          </div>

          <label className="flex items-center gap-2">
            <input type="checkbox" className="size-4 accent-primary" disabled={disabled} {...register("modelChoiceEnabled")} />
            {text.modelChoice}
          </label>

          <div className="grid gap-1.5">
            <Label htmlFor="ai-instructions">{text.instructions}</Label>
            <Textarea
              id="ai-instructions"
              rows={5}
              disabled={disabled}
              placeholder={text.instructionsExample}
              aria-describedby="ai-instructions-hint"
              {...register("instructions")}
            />
            <p id="ai-instructions-hint" className="text-xs text-muted-foreground">
              {text.instructionsHint} {text.counter(instructions?.length ?? 0, AI_INSTRUCTIONS_MAX)}
            </p>
            {errors.instructions ? <p className="text-destructive">{errors.instructions.message}</p> : null}
          </div>

          <Button type="submit" disabled={disabled || !isDirty || pending}>
            {text.save}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}

export default function SettingsPanel() {
  const queryClient = useQueryClient();
  const { user, tenant, billing, reloadAccount } = useAuth();
  const tenantId = tenant?.id ?? "";
  const readOnly = billing?.state === "read_only";
  const [enabling, setEnabling] = useState(false);

  const query = useQuery({
    queryKey: aiKeys.settings(tenantId),
    queryFn: () => apiFetch<AiSettings>("/api/ai/settings"),
    retry: false,
  });
  const settings = query.data;

  // Menu, botão do painel e aviso dependem do que acabou de mudar.
  const changed = async (message: string) => {
    toast.success(message);
    await Promise.all([queryClient.invalidateQueries({ queryKey: ["ai", tenantId] }), reloadAccount()]);
  };
  const failed = (error: Error) => {
    toast.error(error.message);
    if (error instanceof ApiError && error.code === "AI_TERMS_REQUIRED") {
      void queryClient.invalidateQueries({ queryKey: aiKeys.settings(tenantId) });
    }
  };
  const save = useMutation({
    mutationFn: (changes: UpdateAiSettings) =>
      apiFetch<AiSettings>("/api/ai/settings", { method: "PUT", body: JSON.stringify(changes) }),
    onSuccess: (_data, changes) => {
      setEnabling(false);
      return changed(changes.enabled ? text.enabled : text.saved);
    },
    onError: failed,
  });
  const disable = useMutation({
    mutationFn: () => apiFetch("/api/ai/settings/disable", { method: "POST" }),
    onSuccess: () => changed(text.disabled),
    onError: failed,
  });

  return (
    <QueryState {...query}>
      {settings ? (
        <div className="space-y-6 text-sm">
          {readOnly ? <p role="status">{text.readOnly}</p> : null}
          <RefusedKeyNotice />

          <Card>
            <CardHeader>
              <CardTitle className="text-base">{text.statusTitle}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <p>{settings.enabled ? text.on : text.off}</p>
              {settings.featureInPlan ? (
                <p className="text-muted-foreground">{text.limit(settings.monthlyLimit)}</p>
              ) : (
                <p>
                  {text.notInPlan}{" "}
                  <Link to="/app/assinatura" className="font-medium text-primary hover:underline">
                    {text.changePlan}
                  </Link>
                </p>
              )}
              {settings.configured || settings.keyRefused ? null : <p className="text-destructive">{text.notConfigured}</p>}
              {settings.enabled && settings.terms.acceptedVersion && settings.terms.acceptedAt ? (
                <p className="text-muted-foreground">
                  {text.acceptedAt(
                    settings.terms.acceptedVersion,
                    new Date(settings.terms.acceptedAt).toLocaleDateString("pt-BR"),
                  )}
                </p>
              ) : null}
              {settings.enabled ? (
                <Button variant="outline" disabled={disable.isPending} onClick={() => disable.mutate()}>
                  {text.disable}
                </Button>
              ) : (
                <Button disabled={readOnly || !settings.featureInPlan} onClick={() => setEnabling(true)}>
                  {text.enable}
                </Button>
              )}
            </CardContent>
          </Card>

          <ReachCard
            // O formulário recomeça do que o servidor gravou.
            key={`${settings.sets.join()}:${settings.personalDataEnabled}`}
            settings={settings}
            readOnly={readOnly}
            needsTotp={Boolean(user?.twoFactorEnabled)}
            pending={save.isPending}
            onSave={save.mutate}
          />
          <PreferencesForm settings={settings} readOnly={readOnly} pending={save.isPending} onSave={save.mutate} />
          {settings.portal ? (
            <PortalCard
              // Recomeça do que o servidor gravou, com a confirmação fechada.
              key={`portal:${settings.portalEnabled}`}
              settings={settings}
              portal={settings.portal}
              readOnly={readOnly}
              needsTotp={Boolean(user?.twoFactorEnabled)}
              pending={save.isPending}
              onSave={save.mutate}
            />
          ) : null}
          <KeysCard readOnly={readOnly} featureInPlan={settings.featureInPlan} />
          <UsageCard />
          <ActivityCard />

          {enabling ? (
            <EnableDialog
              terms={settings.terms}
              needsTotp={Boolean(user?.twoFactorEnabled)}
              pending={save.isPending}
              onCancel={() => setEnabling(false)}
              onConfirm={(identity) =>
                save.mutate({ enabled: true, acceptTerms: settings.terms.version, identity })
              }
            />
          ) : null}
        </div>
      ) : null}
    </QueryState>
  );
}
