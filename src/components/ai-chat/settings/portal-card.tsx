import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm, useWatch } from "react-hook-form";
import { labels } from "@/components/ai-chat/labels";
import { EnableDialog } from "@/components/ai-chat/settings/enable-dialog";
import { portalSettingsLabels as text, settingsLabels } from "@/components/ai-chat/settings/labels";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  AI_PORTAL_CAP_MAX,
  AI_PORTAL_DAILY_MAX,
  AI_PORTAL_INSTRUCTIONS_MAX,
  type AiSettings,
  aiSettingsFieldsSchema,
  type UpdateAiSettings,
} from "@/lib/schemas/ai-chat";

const formSchema = aiSettingsFieldsSchema.pick({
  portalEnabled: true,
  portalInstructions: true,
  portalModelId: true,
  portalDailyPerCustomer: true,
  portalMonthlyCap: true,
});
type FormValues = Pick<
  AiSettings,
  | "portalEnabled"
  | "portalInstructions"
  | "portalModelId"
  | "portalDailyPerCustomer"
  | "portalMonthlyCap"
>;

/** O assistente do cliente no portal. Ligar pede a senha: gente de fora passa a gastar a cota. */
export function PortalCard({
  settings,
  portal,
  readOnly,
  needsTotp,
  pending,
  onSave,
}: {
  settings: AiSettings;
  portal: NonNullable<AiSettings["portal"]>;
  readOnly: boolean;
  needsTotp: boolean;
  pending: boolean;
  onSave: (changes: UpdateAiSettings) => void;
}) {
  const { register, handleSubmit, control, setValue, formState } = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    values: {
      portalEnabled: settings.portalEnabled,
      portalInstructions: settings.portalInstructions,
      portalModelId: settings.portalModelId,
      portalDailyPerCustomer: settings.portalDailyPerCustomer,
      portalMonthlyCap: settings.portalMonthlyCap,
    },
  });
  const [confirming, setConfirming] = useState<UpdateAiSettings | null>(null);
  const [modelId, instructions] = useWatch({ control, name: ["portalModelId", "portalInstructions"] });
  const { dirtyFields, errors, isDirty } = formState;
  const disabled = readOnly || !settings.featureInPlan;

  const submit = handleSubmit((values) => {
    const changes: UpdateAiSettings = Object.fromEntries(
      Object.entries(values).filter(([key]) => key in dirtyFields),
    );
    if (changes.portalEnabled) setConfirming(changes);
    else onSave(changes);
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{text.title}</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-4">
          <p className="text-muted-foreground">{text.hint}</p>
          <p className="text-muted-foreground">{text.privacy}</p>
          {settings.enabled ? null : <p>{text.needsTeam}</p>}
          {portal.configured ? null : <p className="text-destructive">{text.notConfigured}</p>}

          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              disabled={disabled}
              {...register("portalEnabled")}
            />
            <span>
              {text.enabled}
              <span className="block text-xs text-muted-foreground">{text.quotaWarning}</span>
            </span>
          </label>

          <div className="grid gap-1.5">
            <Label htmlFor="ai-portal-instructions">{text.instructions}</Label>
            <Textarea
              id="ai-portal-instructions"
              rows={5}
              disabled={disabled}
              placeholder={text.instructionsExample}
              aria-describedby="ai-portal-instructions-hint"
              {...register("portalInstructions")}
            />
            <p id="ai-portal-instructions-hint" className="text-xs text-muted-foreground">
              {text.instructionsHint}{" "}
              {settingsLabels.counter(instructions?.length ?? 0, AI_PORTAL_INSTRUCTIONS_MAX)}
            </p>
            {errors.portalInstructions ? (
              <p className="text-destructive">{errors.portalInstructions.message}</p>
            ) : null}
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="ai-portal-model">{text.model}</Label>
            <select
              id="ai-portal-model"
              disabled={disabled}
              value={modelId ?? ""}
              aria-describedby="ai-portal-model-hint"
              onChange={(event) =>
                setValue("portalModelId", event.target.value || null, { shouldDirty: true })
              }
              className="h-9 rounded-lg border border-input bg-background px-2"
            >
              <option value="">{settingsLabels.platformDefault}</option>
              {modelId && !portal.models.some(({ id }) => id === modelId) ? (
                <option value={modelId} disabled>
                  {labels.modelMissing}
                </option>
              ) : null}
              {portal.models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.label}
                </option>
              ))}
            </select>
            <p id="ai-portal-model-hint" className="text-xs text-muted-foreground">
              {text.modelHint}
            </p>
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="grid content-start gap-1.5">
              <Label htmlFor="ai-portal-daily">{text.daily}</Label>
              <Input
                id="ai-portal-daily"
                type="number"
                min={1}
                max={AI_PORTAL_DAILY_MAX}
                disabled={disabled}
                {...register("portalDailyPerCustomer", { valueAsNumber: true })}
              />
              {errors.portalDailyPerCustomer ? (
                <p className="text-destructive">{errors.portalDailyPerCustomer.message}</p>
              ) : null}
            </div>
            <div className="grid content-start gap-1.5">
              <Label htmlFor="ai-portal-cap">{text.cap}</Label>
              <Input
                id="ai-portal-cap"
                type="number"
                min={0}
                max={AI_PORTAL_CAP_MAX}
                disabled={disabled}
                aria-describedby="ai-portal-cap-hint"
                {...register("portalMonthlyCap", {
                  // Vazio é "sem teto"; zero é teto de zero.
                  setValueAs: (value: string | number | null) =>
                    value === "" || value === null ? null : Number(value),
                })}
              />
              <p id="ai-portal-cap-hint" className="text-xs text-muted-foreground">
                {text.capHint}
              </p>
              {errors.portalMonthlyCap ? (
                <p className="text-destructive">{errors.portalMonthlyCap.message}</p>
              ) : null}
            </div>
          </div>

          <Button type="submit" disabled={disabled || !isDirty || pending}>
            {settingsLabels.save}
          </Button>
        </form>

        {confirming ? (
          <EnableDialog
            title={text.confirmTitle}
            hint={text.quotaWarning}
            needsTotp={needsTotp}
            pending={pending}
            onCancel={() => setConfirming(null)}
            onConfirm={(identity) => onSave({ ...confirming, identity })}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}
