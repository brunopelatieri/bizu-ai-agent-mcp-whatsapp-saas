import { useMutation, useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { Link, Navigate, useLocation } from "react-router";
import { TermsBlock } from "@/components/assistants/terms-block";
import {
  AuthShell,
  AuthSpinner,
  authInputClassName,
  authLinkClassName,
} from "@/components/auth/auth-shell";
import { Button } from "@/components/ui/button";
import { ApiError, apiFetch } from "@/lib/api/client";
import type {
  AssistantAuthorization,
  AssistantRequestView,
  AssistantTerms,
} from "@/lib/schemas/assistants";
import { useAuth } from "@/providers/auth-provider";

const PATH = "/api/me/assistants/authorization";

type Organization = AssistantRequestView["organizations"][number];

const Screen = ({ children }: { children: ReactNode }) => (
  <AuthShell title="Autorizar assistente" subtitle="Confira o aplicativo antes de autorizar">
    <div className="space-y-4 text-sm">{children}</div>
  </AuthShell>
);

const isInvalidRequest = (error: unknown) =>
  error instanceof ApiError && error.code === "ASSISTANT_REQUEST_INVALID";

/** Pedido que não vale mais, ou falha ao lê-lo. Nada aqui volta ao aplicativo: o endereço não foi provado. */
function Problem({ error, retry }: { error: Error; retry: () => void }) {
  const code = error instanceof ApiError ? error.code : undefined;

  if (isInvalidRequest(error)) {
    return (
      <Screen>
        <p className="font-medium">Pedido inválido ou vencido.</p>
        <p className="text-muted-foreground">Volte ao aplicativo e comece a conexão de novo.</p>
      </Screen>
    );
  }

  return (
    <Screen>
      <p role="alert" className="text-destructive">
        {error.message}
      </p>
      {code === "PHONE_UNVERIFIED" || code === "EMAIL_NOT_VERIFIED" ? (
        // A área logada mostra a confirmação que falta.
        <Link to="/app" className={authLinkClassName}>
          Terminar a confirmação da conta e voltar ao aplicativo
        </Link>
      ) : (
        <Button variant="outline" onClick={retry}>
          Tentar novamente
        </Button>
      )}
    </Screen>
  );
}

function Application({ app }: { app: AssistantRequestView["app"] }) {
  return (
    <div className="space-y-2">
      <div>
        <p className="text-lg font-semibold break-words">{app.name}</p>
        <dl className="text-muted-foreground">
          {app.documentHost ? (
            <div className="flex gap-1">
              <dt>Identificado por</dt>
              <dd className="break-all font-medium text-foreground">{app.documentHost}</dd>
            </div>
          ) : null}
          <div className="flex gap-1">
            <dt>Volta para</dt>
            <dd className="break-all font-medium text-foreground">{app.returnHost}</dd>
          </div>
        </dl>
      </div>
      {app.loopback ? (
        <p role="note" className="text-amber-400">
          O retorno é um programa neste computador. Só autorize se você acabou de pedir a conexão nele.
        </p>
      ) : null}
      {app.selfRegistered ? (
        <p role="note" className="text-amber-400">
          Este aplicativo se registrou sozinho: ninguém conferiu o nome dele. Confie no endereço de
          retorno.
        </p>
      ) : null}
    </div>
  );
}

function Choice({
  checked,
  disabled,
  onChange,
  children,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange?: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex items-start gap-2">
      <input
        type="checkbox"
        className="mt-1"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange?.(event.target.checked)}
      />
      <span>{children}</span>
    </label>
  );
}

type Choices = { write: boolean; remove: boolean; sets: Organization["ceiling"]["sets"] };

const NOTHING: Choices = { write: false, remove: false, sets: [] };

type FormProps = {
  view: AssistantRequestView;
  request: string;
  pending: boolean;
  answer: (body: AssistantAuthorization) => void;
};

/** A conexão da plataforma: nada a escolher, porque ela só consulta. */
function PlatformForm({
  terms,
  request,
  pending,
  answer,
}: Omit<FormProps, "view"> & { terms: AssistantTerms }) {
  const [accepted, setAccepted] = useState(false);

  return (
    <>
      <div className="space-y-1">
        <p className="font-medium">O que o assistente poderá fazer</p>
        <Choice checked disabled>
          Consultar organizações, planos e contas da plataforma
        </Choice>
        <p className="text-muted-foreground">
          Ele não altera nada e não vê os clientes das organizações. Você revoga em Administração →
          Assistentes.
        </p>
      </div>
      <TermsBlock terms={terms} open accepted={accepted} onAccept={setAccepted} />
      <Button
        className="w-full"
        disabled={pending || !accepted}
        onClick={() =>
          answer({ accept: true, request, scope: "platform", termsVersion: terms.version })
        }
      >
        Autorizar a plataforma
      </Button>
    </>
  );
}

/** A opção "Plataforma" só existe para quem cumpre as travas, e nunca vem marcada. */
function AuthorizationForm(props: FormProps) {
  const { view, request, pending, answer } = props;
  const [platform, setPlatform] = useState(false);

  if (!view.platform) return <OrganizationForm {...props} />;

  return (
    <>
      <fieldset className="space-y-2">
        <legend className="mb-1 font-medium">Conectar a</legend>
        {(
          [
            [false, "Uma organização"],
            [true, "Plataforma (administração)"],
          ] as const
        ).map(([value, label]) => (
          <label key={label} className="flex items-center gap-2">
            <input
              type="radio"
              name="alvo"
              checked={platform === value}
              onChange={() => setPlatform(value)}
            />
            {label}
          </label>
        ))}
      </fieldset>
      {platform ? (
        <>
          <PlatformForm
            terms={view.platform.terms}
            request={request}
            pending={pending}
            answer={answer}
          />
          <Refuse request={request} pending={pending} answer={answer} />
        </>
      ) : (
        <OrganizationForm {...props} />
      )}
    </>
  );
}

function Refuse({ request, pending, answer }: Omit<FormProps, "view">) {
  return (
    <Button
      variant="outline"
      className="w-full"
      disabled={pending}
      onClick={() => answer({ accept: false, request })}
    >
      Recusar
    </Button>
  );
}

function OrganizationForm({ view, request, pending, answer }: FormProps) {
  const only = view.organizations.length === 1 ? view.organizations[0].id : "";
  const [tenantId, setTenantId] = useState(only);
  const [choices, setChoices] = useState<Choices>(NOTHING);
  const [accepted, setAccepted] = useState(false);
  const organization = view.organizations.find(({ id }) => id === tenantId);
  const change = (patch: Partial<Choices>) => setChoices((value) => ({ ...value, ...patch }));

  const refuse = <Refuse request={request} pending={pending} answer={answer} />;

  if (view.organizations.length === 0) {
    return (
      <>
        <p className="font-medium">Nenhuma organização disponível.</p>
        <p className="text-muted-foreground">
          Para conectar, a organização precisa ter os assistentes ligados em Configurações, o plano
          precisa incluir o recurso e o seu papel precisa permitir. Se ela exige verificação em duas
          etapas, ative antes a sua.
        </p>
        {refuse}
      </>
    );
  }

  const areas = view.sets.filter((set) => organization?.ceiling.sets.includes(set.id));

  return (
    <>
      <label className="grid gap-1.5">
        <span className="font-medium">Organização</span>
        <select
          className={`${authInputClassName} rounded-md border border-white/10`}
          value={tenantId}
          onChange={(event) => {
            // O teto é de cada organização: a escolha anterior não passa adiante.
            setTenantId(event.target.value);
            setChoices(NOTHING);
          }}
        >
          {only ? null : <option value="">Escolha a organização</option>}
          {view.organizations.map(({ id, name }) => (
            <option key={id} value={id}>
              {name}
            </option>
          ))}
        </select>
      </label>

      {organization ? (
        <fieldset className="space-y-2">
          <legend className="mb-1 font-medium">O que o assistente poderá fazer</legend>
          <Choice checked disabled>
            Consultar
          </Choice>
          {organization.ceiling.write ? (
            <Choice checked={choices.write} onChange={(write) => change({ write })}>
              Criar e editar
            </Choice>
          ) : null}
          {organization.ceiling.delete ? (
            <Choice checked={choices.remove} onChange={(remove) => change({ remove })}>
              Pedir exclusão (você aprova cada uma no Bizu)
            </Choice>
          ) : null}
          {areas.length > 0 ? <p className="pt-2 font-medium">Áreas</p> : null}
          {areas.map((set) => (
            <Choice
              key={set.id}
              checked={choices.sets.includes(set.id)}
              onChange={(checked) =>
                change({
                  sets: checked
                    ? [...choices.sets, set.id]
                    : choices.sets.filter((id) => id !== set.id),
                })
              }
            >
              {set.label}
              {set.personalData ? (
                <span className="text-muted-foreground"> (contém dados de clientes)</span>
              ) : null}
            </Choice>
          ))}
        </fieldset>
      ) : null}

      <TermsBlock terms={view.terms} open accepted={accepted} onAccept={setAccepted} />

      <div className="grid gap-2">
        <Button
          className="w-full"
          disabled={pending || !organization || !accepted}
          onClick={() =>
            answer({
              accept: true,
              request,
              scope: "tenant",
              tenantId,
              writeEnabled: choices.write,
              deleteEnabled: choices.remove,
              sets: choices.sets,
              termsVersion: view.terms.version,
            })
          }
        >
          Autorizar
        </Button>
        {refuse}
      </div>
    </>
  );
}

function Consent({ request }: { request: string }) {
  const { user } = useAuth();
  const view = useQuery({
    queryKey: ["assistant-authorization", user?.id, request],
    queryFn: () =>
      apiFetch<AssistantRequestView>(`${PATH}?request=${encodeURIComponent(request)}`),
    retry: false,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
  });
  // O endereço de volta vem do servidor, que o conferiu; a tela só navega até ele.
  const send = useMutation({
    mutationFn: (body: AssistantAuthorization) =>
      apiFetch<{ url: string }>(PATH, { method: "POST", body: JSON.stringify(body) }),
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (error) => {
      if (error instanceof ApiError && error.code === "TERMS_OUTDATED") void view.refetch();
    },
  });

  if (view.isPending) return <AuthSpinner />;
  if (view.isError) return <Problem error={view.error} retry={() => void view.refetch()} />;
  if (isInvalidRequest(send.error)) return <Problem error={send.error as Error} retry={() => {}} />;

  if (send.isSuccess) {
    return (
      <Screen>
        <p role="status">Voltando ao aplicativo…</p>
      </Screen>
    );
  }

  return (
    <Screen>
      <Application app={view.data.app} />
      <AuthorizationForm
        // Termo novo: a caixa volta a ficar desmarcada.
        key={`${view.data.terms.version} ${view.data.platform?.terms.version}`}
        view={view.data}
        request={request}
        pending={send.isPending}
        answer={(body) => send.mutate(body)}
      />
      {send.isPending ? <p role="status">Autorizando…</p> : null}
      {send.error ? (
        <p role="alert" className="text-destructive">
          {send.error.message}
        </p>
      ) : null}
      <ul className="space-y-1 border-t border-white/10 pt-3 text-xs text-muted-foreground">
        <li>O que o assistente consultar vai para a empresa que oferece o aplicativo.</li>
        <li>Ele age em seu nome, com as suas permissões.</li>
        <li>Você revoga quando quiser na tela Assistentes, em Configurações ou na Administração.</li>
        <li>Você está na conta {user?.email}.</li>
      </ul>
    </Screen>
  );
}

/** A tela do aceite. O `GET` só mostra: quem autoriza é o botão, com um `POST`. */
export function AuthorizeAssistantPage() {
  const { user, loading } = useAuth();
  const { pathname, search } = useLocation();

  if (loading) return <AuthSpinner />;
  if (!user) {
    return <Navigate to={`/login?next=${encodeURIComponent(pathname + search)}`} replace />;
  }

  return <Consent request={search.slice(1)} />;
}
