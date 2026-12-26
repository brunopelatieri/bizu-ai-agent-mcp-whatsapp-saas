import { type FormEvent, useState } from "react";
import { EnableDialog } from "@/components/ai-chat/settings/enable-dialog";
import { settingsLabels as text } from "@/components/ai-chat/settings/labels";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { AI_SET_LABELS, type AiSettings, type UpdateAiSettings } from "@/lib/schemas/ai-chat";

/** O teto da organização: as áreas que o assistente consulta e o interruptor dos dados pessoais. */
export function ReachCard({
  settings,
  readOnly,
  needsTotp,
  pending,
  onSave,
}: {
  settings: AiSettings;
  readOnly: boolean;
  needsTotp: boolean;
  pending: boolean;
  onSave: (changes: UpdateAiSettings) => void;
}) {
  // Só as que este servidor oferece: a de um módulo desligado não aparece nem é enviada.
  const offered = settings.areas.map(({ id }) => id);
  const saved = settings.sets.filter((set) => offered.includes(set));
  const [sets, setSets] = useState(saved);
  const [personalData, setPersonalData] = useState(settings.personalDataEnabled);
  const [confirming, setConfirming] = useState(false);
  const disabled = readOnly || !settings.featureInPlan;
  const releasing = personalData && !settings.personalDataEnabled;
  const dirty =
    personalData !== settings.personalDataEnabled ||
    sets.length !== saved.length ||
    sets.some((set) => !saved.includes(set));

  const changes = { sets, personalDataEnabled: personalData };

  function release(next: boolean) {
    setPersonalData(next);
    if (next) return;
    const personal = settings.areas.filter((area) => area.personalData).map(({ id }) => id);
    setSets((current) => current.filter((set) => !personal.includes(set)));
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (releasing) setConfirming(true);
    else onSave(changes);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{text.reachTitle}</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-4">
          <p className="text-muted-foreground">{text.reachHint}</p>
          <p className="text-muted-foreground">{text.reachBasic}</p>

          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-0.5 size-4 accent-primary"
              disabled={disabled}
              checked={personalData}
              onChange={(event) => release(event.target.checked)}
            />
            <span>
              {text.personalData}
              <span className="block text-xs text-muted-foreground">{text.personalDataHint}</span>
            </span>
          </label>

          <ul className="space-y-3">
            {settings.areas.map((area) => (
              <li key={area.id}>
                <label className="flex items-start gap-2">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-primary"
                    disabled={disabled || (area.personalData && !personalData)}
                    checked={sets.includes(area.id)}
                    onChange={({ target }) =>
                      setSets((current) =>
                        target.checked
                          ? [...current, area.id]
                          : current.filter((set) => set !== area.id),
                      )
                    }
                  />
                  <span>
                    {AI_SET_LABELS[area.id]}{" "}
                    {area.personalData ? <Badge variant="outline">{text.personalTag}</Badge> : null}
                    <span className="block text-xs text-muted-foreground">
                      {text.areaHints[area.id]}
                    </span>
                  </span>
                </label>
              </li>
            ))}
          </ul>

          <Button type="submit" disabled={disabled || !dirty || pending}>
            {text.save}
          </Button>
        </form>

        {confirming ? (
          <EnableDialog
            title={text.releaseTitle}
            hint={text.personalDataHint}
            confirmLabel={text.release}
            needsTotp={needsTotp}
            pending={pending}
            onCancel={() => setConfirming(false)}
            onConfirm={(identity) => onSave({ ...changes, identity })}
          />
        ) : null}
      </CardContent>
    </Card>
  );
}
