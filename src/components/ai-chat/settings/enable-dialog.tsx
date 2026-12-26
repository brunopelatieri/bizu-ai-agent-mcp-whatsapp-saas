import { type FormEvent, useState } from "react";
import { settingsLabels as text } from "@/components/ai-chat/settings/labels";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { AiLegalText, UpdateAiSettings } from "@/lib/schemas/ai-chat";

/** Prova de identidade para ligar ou liberar; com `terms`, também o termo e o aceite. */
export function EnableDialog({
  terms,
  title = terms?.title,
  hint = text.enableHint,
  confirmLabel = text.enable,
  needsTotp,
  pending,
  onConfirm,
  onCancel,
}: {
  terms?: AiLegalText;
  title?: string;
  hint?: string;
  confirmLabel?: string;
  needsTotp: boolean;
  pending: boolean;
  onConfirm: (identity: NonNullable<UpdateAiSettings["identity"]>) => void;
  onCancel: () => void;
}) {
  const [accepted, setAccepted] = useState(false);
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const ready = (accepted || !terms) && password.length > 0 && (!needsTotp || totp.length === 6);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (ready) onConfirm({ password, ...(needsTotp ? { totp } : {}) });
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
            <DialogDescription>{hint}</DialogDescription>
          </DialogHeader>

          {terms ? (
            <>
              <div className="space-y-2">
                {terms.paragraphs.map((paragraph) => (
                  <p key={paragraph}>{paragraph}</p>
                ))}
              </div>

              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-0.5 size-4 accent-primary"
                  checked={accepted}
                  onChange={(event) => setAccepted(event.target.checked)}
                />
                {text.accept}
              </label>
            </>
          ) : null}

          <div className="grid gap-1.5">
            <Label htmlFor="ai-enable-password">{text.password}</Label>
            <Input
              id="ai-enable-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>

          {needsTotp ? (
            <div className="grid gap-1.5">
              <Label htmlFor="ai-enable-totp">{text.totp}</Label>
              <Input
                id="ai-enable-totp"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={totp}
                onChange={(event) => setTotp(event.target.value.replace(/\D/g, ""))}
              />
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onCancel}>
              {text.cancel}
            </Button>
            <Button type="submit" disabled={!ready || pending}>
              {confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
