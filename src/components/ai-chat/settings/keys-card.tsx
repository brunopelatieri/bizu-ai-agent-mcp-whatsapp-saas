import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import { QueryState } from "@/components/admin/query-state";
import { aiKeys } from "@/components/ai-chat/queries";
import { settingsLabels as text } from "@/components/ai-chat/settings/labels";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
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
import { apiFetch } from "@/lib/api/client";
import { type AiKeys, aiKeySecretSchema } from "@/lib/schemas/ai-chat";
import { useAuth } from "@/providers/auth-provider";

type Provider = AiKeys["providers"][number];
type Identity = { password: string; totp?: string };
type Change = { provider: Provider; action: "save" | "remove" };
type Request = { providerId: string; method: "PUT" | "DELETE"; body: object };

const keysQuery = (tenantId: string) => ({
  queryKey: aiKeys.keys(tenantId),
  queryFn: () => apiFetch<AiKeys>("/api/ai/keys"),
  retry: false,
});

/** No topo do painel: o provedor recusou uma chave, e as conversas que dependem dela pararam. */
export function RefusedKeyNotice() {
  const keys = useQuery(keysQuery(useAuth().tenant?.id ?? "")).data;
  const refused = keys?.providers.filter(({ key }) => key?.status === "invalid") ?? [];
  if (refused.length === 0) return null;

  return (
    <p role="alert" className="text-destructive">
      {text.keyRefused(refused.map(({ label }) => label).join(", "))}
    </p>
  );
}

/** Chave e prova de identidade. Fechar descarta o que foi digitado: nada fica no cache nem na URL. */
function KeyDialog({
  change: { provider, action },
  needsTotp,
  pending,
  onConfirm,
  onCancel,
}: {
  change: Change;
  needsTotp: boolean;
  pending: boolean;
  onConfirm: (body: { apiKey?: string; identity: Identity }) => void;
  onCancel: () => void;
}) {
  const saving = action === "save";
  const [apiKey, setApiKey] = useState("");
  const [password, setPassword] = useState("");
  const [totp, setTotp] = useState("");
  const parsed = aiKeySecretSchema.safeParse(apiKey);
  const problem = saving && apiKey && !parsed.success ? parsed.error.issues[0]?.message : undefined;
  const ready =
    (!saving || parsed.success) && password.length > 0 && (!needsTotp || totp.length === 6);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!ready || pending) return;
    onConfirm({
      ...(saving ? { apiKey } : {}),
      identity: { password, ...(needsTotp ? { totp } : {}) },
    });
  }

  return (
    <Dialog open onOpenChange={(next) => !next && onCancel()}>
      <DialogContent className="max-h-[90svh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>
              {saving ? text.keySaveTitle(provider.label) : text.keyRemoveTitle(provider.label)}
            </DialogTitle>
            <DialogDescription>{saving ? text.keySaveHint : text.keyRemoveHint}</DialogDescription>
          </DialogHeader>

          {saving ? (
            <div className="grid gap-1.5">
              <Label htmlFor="ai-key-secret">{text.keyField}</Label>
              <Input
                id="ai-key-secret"
                type="password"
                autoComplete="off"
                spellCheck={false}
                aria-invalid={Boolean(problem)}
                aria-describedby={problem ? "ai-key-problem" : undefined}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
              />
              {problem ? (
                <p id="ai-key-problem" className="text-destructive">
                  {problem}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="grid gap-1.5">
            <Label htmlFor="ai-key-password">{text.password}</Label>
            <Input
              id="ai-key-password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>

          {needsTotp ? (
            <div className="grid gap-1.5">
              <Label htmlFor="ai-key-totp">{text.totp}</Label>
              <Input
                id="ai-key-totp"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                value={totp}
                onChange={(event) => setTotp(event.target.value.replace(/\D/g, ""))}
              />
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" disabled={pending} onClick={onCancel}>
              {text.cancel}
            </Button>
            <Button
              type="submit"
              variant={saving ? "default" : "destructive"}
              disabled={!ready || pending}
            >
              {saving ? text.keySave : text.keyRemove}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const dateOf = (value: string | null) => (value ? new Date(value).toLocaleDateString("pt-BR") : "");

function KeyStatus({ provider }: { provider: Provider }) {
  const { key } = provider;
  if (!key) return <p className="text-muted-foreground">{text.keyAbsent}</p>;

  return key.status === "active" ? (
    <p className="text-muted-foreground">{text.keyActive(key.last4, dateOf(key.validatedAt))}</p>
  ) : (
    <p className="text-destructive">{text.keyInvalid(key.last4)}</p>
  );
}

/** Chave própria por provedor. O servidor nunca devolve a chave: só a situação e o final dela. */
export function KeysCard({ readOnly, featureInPlan }: { readOnly: boolean; featureInPlan: boolean }) {
  const queryClient = useQueryClient();
  const { user, tenant } = useAuth();
  const tenantId = tenant?.id ?? "";
  const query = useQuery(keysQuery(tenantId));
  const [change, setChange] = useState<Change | null>(null);

  const save = useMutation({
    mutationFn: ({ providerId, method, body }: Request) =>
      apiFetch<AiKeys>(`/api/ai/keys/${providerId}`, { method, body: JSON.stringify(body) }),
    onSuccess: async (_data, { method }) => {
      setChange(null);
      toast.success(method === "PUT" ? text.keySaved : text.keyRemoved);
      // Modelos oferecidos, situação e a caixa de texto da conversa dependem da chave.
      await queryClient.invalidateQueries({ queryKey: ["ai", tenantId] });
    },
    onError: (error) => toast.error(error.message),
    // Com o `reset` do envio, a chave digitada não fica guardada no estado da mutação.
    gcTime: 0,
  });
  const providers = query.data?.providers ?? [];

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{text.keysTitle}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-muted-foreground">{text.keysHint}</p>
        <QueryState {...query}>
          {providers.length === 0 ? (
            <p>{text.keysEmpty}</p>
          ) : (
            <ul className="divide-y divide-border">
              {providers.map((provider) => (
                <li
                  key={provider.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div>
                    <p className="font-medium">{provider.label}</p>
                    <KeyStatus provider={provider} />
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      disabled={readOnly || !featureInPlan}
                      aria-label={text.keyActionOf(
                        provider.key ? text.keyReplace : text.keyAdd,
                        provider.label,
                      )}
                      onClick={() => setChange({ provider, action: "save" })}
                    >
                      {provider.key ? text.keyReplace : text.keyAdd}
                    </Button>
                    {provider.key ? (
                      <Button
                        variant="outline"
                        disabled={readOnly}
                        aria-label={text.keyActionOf(text.keyRemove, provider.label)}
                        onClick={() => setChange({ provider, action: "remove" })}
                      >
                        {text.keyRemove}
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </QueryState>

        {change ? (
          <KeyDialog
            change={change}
            needsTotp={Boolean(user?.twoFactorEnabled)}
            pending={save.isPending}
            // Enquanto a chave é testada, fechar pareceria cancelar o que o servidor ainda vai gravar.
            onCancel={() => !save.isPending && setChange(null)}
            onConfirm={(body) =>
              save.mutate(
                {
                  providerId: change.provider.id,
                  method: change.action === "save" ? "PUT" : "DELETE",
                  body,
                },
                { onSettled: () => save.reset() },
              )
            }
          />
        ) : null}
      </CardContent>
    </Card>
  );
}
