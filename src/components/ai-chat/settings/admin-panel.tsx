import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link } from "react-router";
import { toast } from "sonner";
import { QueryState } from "@/components/admin/query-state";
import { EnableDialog } from "@/components/ai-chat/settings/enable-dialog";
import { aiKeys } from "@/components/ai-chat/queries";
import { adminSettingsLabels as own, settingsLabels as text } from "@/components/ai-chat/settings/labels";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { apiFetch } from "@/lib/api/client";
import type { AdminChatSettings, UpdateAdminChat } from "@/lib/schemas/ai-chat";
import { useAuth } from "@/providers/auth-provider";

const URL = "/api/admin/ai/settings";
const KEY = aiKeys.settings("platform");

/** O interruptor e o termo do assistente da administração, em `/admin/ia`. Só o proprietário vê. */
export default function AdminPanel() {
  const queryClient = useQueryClient();
  const { reloadAccount } = useAuth();
  const query = useQuery({ queryKey: KEY, queryFn: () => apiFetch<AdminChatSettings>(URL) });
  const [enabling, setEnabling] = useState(false);
  const settings = query.data;

  const save = useMutation({
    mutationFn: (body: UpdateAdminChat) =>
      apiFetch<AdminChatSettings>(URL, { method: "PUT", body: JSON.stringify(body) }),
    onSuccess: async (saved) => {
      setEnabling(false);
      toast.success(saved.enabled ? text.enabled : text.disabled);
      queryClient.setQueryData(KEY, saved);
      // O menu, o botão da barra e a conversa dependem de `/api/me` e da configuração.
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: aiKeys.config("platform") }),
        reloadAccount(),
      ]);
    },
    onError: (error) => {
      toast.error(error.message);
      void queryClient.invalidateQueries({ queryKey: KEY });
    },
  });

  return (
    <QueryState {...query}>
      {settings ? (
        <Card className="max-w-3xl">
          <CardHeader>
            <CardTitle className="text-base">{own.title}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4 text-sm">
            <p>{settings.enabled ? own.on : text.off}</p>
            <p className="text-muted-foreground">{own.hint}</p>
            {settings.twoFactorEnabled ? null : (
              <p role="note">
                {own.needs2fa}{" "}
                <Link to="/admin/configuracoes/seguranca" className="text-primary hover:underline">
                  {own.security}
                </Link>
                .
              </p>
            )}
            {settings.configured ? null : <p role="note">{own.notConfigured}</p>}
            {settings.enabled && settings.terms.acceptedVersion && settings.terms.acceptedAt ? (
              <p className="text-muted-foreground">
                {text.acceptedAt(
                  settings.terms.acceptedVersion,
                  new Date(settings.terms.acceptedAt).toLocaleDateString("pt-BR"),
                )}
              </p>
            ) : null}
            {settings.enabled ? (
              <Button
                variant="outline"
                disabled={save.isPending}
                onClick={() => save.mutate({ enabled: false })}
              >
                {text.disable}
              </Button>
            ) : (
              <Button
                disabled={save.isPending || !settings.twoFactorEnabled}
                onClick={() => setEnabling(true)}
              >
                {text.enable}
              </Button>
            )}
          </CardContent>

          {enabling ? (
            <EnableDialog
              terms={settings.terms}
              needsTotp
              pending={save.isPending}
              onCancel={() => setEnabling(false)}
              onConfirm={(identity) =>
                save.mutate({ enabled: true, acceptTerms: settings.terms.version, identity })
              }
            />
          ) : null}
        </Card>
      ) : null}
    </QueryState>
  );
}
