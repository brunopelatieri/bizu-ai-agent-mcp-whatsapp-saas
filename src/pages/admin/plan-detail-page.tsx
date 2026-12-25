import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { toast } from "sonner";
import {
  type AdminPlan,
  type AdminPlanPrice,
  useAdminMutation,
  useAdminQuery,
  useIsPlatformOwner,
} from "@/components/admin/admin-api";
import { ConfirmDialog } from "@/components/admin/confirm-dialog";
import { Field } from "@/components/admin/field";
import { OrgList } from "@/components/admin/org-list";
import { PageTitle, QueryState } from "@/components/admin/query-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  formatMoney,
  INTERVAL_LABELS,
  LIMIT_LABELS,
  type LimitMetric,
  limitMetrics,
  PROVIDER_LABELS,
  billingProviderIds,
  priceIntervals,
} from "@/lib/billing/constants";
import { planPriceSchema, updatePlanSchema } from "@/lib/schemas/admin";

const providerItems = billingProviderIds.map((value) => ({
  value,
  label: PROVIDER_LABELS[value],
}));
const intervalItems = priceIntervals.map((value) => ({
  value,
  label: `Por ${INTERVAL_LABELS[value]}`,
}));

/** O que o campo vazio vale nas métricas em que ele não é ilimitado. */
const EMPTY_LIMIT: Partial<Record<LimitMetric, string>> = {
  organizations: "1",
  ai_messages_month: "0",
  agents: "0",
  agent_runs_month: "0",
  agent_triggers: "0",
  agent_replies_month: "0",
  knowledge_bases: "0",
  knowledge_documents: "0",
};

/** "99,90" ou "99.90" em centavos; `null` se não for um valor. */
function toCents(text: string) {
  const value = Number(text.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(value) && value > 0 ? Math.round(value * 100) : null;
}

type ProviderRef = { provider: string; ref: string };

/** O preço some só aqui: o que existe no provedor precisa ser removido lá, à mão. */
function warnProviderRefs(refs: ProviderRef[]) {
  if (refs.length === 0) return;

  toast.warning(
    `Remova também no provedor: ${refs.map(({ provider, ref }) => `${provider} ${ref}`).join(", ")}.`,
    { duration: 12_000 },
  );
}

/** Arquivar e reativar (botão), excluir só sem uso. admin-crud A. */
function PlanActions({ plan }: { plan: AdminPlan }) {
  const navigate = useNavigate();
  const toggle = useAdminMutation(plan.active ? "Plano arquivado." : "Plano reativado.");
  const remove = useAdminMutation<{ providerRefs: ProviderRef[] }>("Plano excluído.");
  const [confirming, setConfirming] = useState(false);
  const inUse = plan.tenants > 0;

  return (
    <Card>
      <CardContent className="flex flex-wrap items-center gap-3 pt-6 text-sm">
        <span>
          {plan.active
            ? "Ativo: aparece em /precos e pode ser escolhido."
            : "Arquivado: fora de /precos e da oferta; segue valendo para quem já o usa."}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            disabled={toggle.isPending}
            onClick={() =>
              toggle.mutate({
                path: `/api/admin/plans/${plan.id}`,
                method: "PATCH",
                body: { active: !plan.active },
              })
            }
          >
            {plan.active ? "Arquivar" : "Reativar"}
          </Button>
          <Button
            variant="destructive"
            size="sm"
            disabled={inUse || remove.isPending}
            onClick={() => setConfirming(true)}
          >
            Excluir plano
          </Button>
        </div>
        {inUse ? (
          <p className="basis-full text-xs text-muted-foreground">
            Em uso por {plan.tenants} {plan.tenants === 1 ? "organização" : "organizações"}: não
            dá para excluir. Arquive para tirá-lo da oferta.
          </p>
        ) : null}
        <ConfirmDialog
          open={confirming}
          title="Excluir plano"
          description="O plano e os preços somem de vez. Não dá para desfazer. Se ele for o padrão do período de teste ou o único gratuito ativo, a exclusão é recusada."
          confirmLabel="Excluir plano"
          pending={remove.isPending}
          onCancel={() => setConfirming(false)}
          onConfirm={() =>
            remove.mutate(
              { path: `/api/admin/plans/${plan.id}`, method: "DELETE" },
              {
                onSuccess: (result) => {
                  warnProviderRefs(result.providerRefs);
                  navigate("/admin/planos");
                },
                onSettled: () => setConfirming(false),
              },
            )
          }
        />
      </CardContent>
    </Card>
  );
}

function PlanForm({ plan, readOnly }: { plan: AdminPlan; readOnly: boolean }) {
  const [name, setName] = useState(plan.name);
  const [description, setDescription] = useState(plan.description ?? "");
  const [features, setFeatures] = useState(plan.features.join(", "));
  const [limits, setLimits] = useState<Record<string, string>>(
    Object.fromEntries(
      limitMetrics.map((metric) => [metric, plan.limits[metric]?.toString() ?? ""]),
    ),
  );
  const [sortOrder, setSortOrder] = useState(String(plan.sortOrder));
  const [isFree, setIsFree] = useState(plan.isFree);
  const save = useAdminMutation("Plano salvo.");

  function submit(event: React.FormEvent) {
    event.preventDefault();

    const parsed = updatePlanSchema.safeParse({
      name,
      description: description.trim() || null,
      features: features
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean),
      // Campo vazio = ilimitado (`null`).
      limits: Object.fromEntries(
        limitMetrics.map((metric) => [
          metric,
          limits[metric]?.trim() ? Number(limits[metric]) : null,
        ]),
      ),
      sortOrder: Number(sortOrder),
      isFree,
    });

    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? "Dados inválidos.");
      return;
    }

    save.mutate({
      path: `/api/admin/plans/${plan.id}`,
      method: "PATCH",
      body: parsed.data,
    });
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Plano</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="grid gap-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Nome">
              {(id) => (
                <Input id={id} value={name} onChange={(e) => setName(e.target.value)} readOnly={readOnly} />
              )}
            </Field>
            <Field label="Ordem na lista">
              {(id) => (
                <Input
                  id={id}
                  type="number"
                  min={0}
                  value={sortOrder}
                  onChange={(e) => setSortOrder(e.target.value)}
                  readOnly={readOnly}
                />
              )}
            </Field>
          </div>
          <Field label="Descrição">
            {(id) => (
              <Input
                id={id}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                readOnly={readOnly}
                maxLength={280}
              />
            )}
          </Field>

          <fieldset className="grid gap-3 sm:grid-cols-4">
            <legend className="mb-1 text-sm font-medium">
              Limites{" "}
              <span className="font-normal text-muted-foreground">
                (vazio = ilimitado; organizações vazio = 1; mensagens de IA vazio = 0)
              </span>
            </legend>
            {limitMetrics.map((metric) => (
              <Field key={metric} label={LIMIT_LABELS[metric]} className="first-letter:uppercase">
                {(id) => (
                  <Input
                    id={id}
                    type="number"
                    min={0}
                    // Vazio nunca é ilimitado em organizações (vale 1) nem em mensagens de IA (vale 0).
                    placeholder={EMPTY_LIMIT[metric]}
                    value={limits[metric] ?? ""}
                    onChange={(e) => setLimits({ ...limits, [metric]: e.target.value })}
                    readOnly={readOnly}
                  />
                )}
              </Field>
            ))}
          </fieldset>

          <Field label="Features (separadas por vírgula)">
            {(id) => (
              <Input
                id={id}
                value={features}
                onChange={(e) => setFeatures(e.target.value)}
                placeholder="ai_chat, audit_export, custom_roles"
                readOnly={readOnly}
              />
            )}
          </Field>

          <div className="flex flex-wrap gap-6 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={isFree}
                disabled={readOnly}
                onChange={(e) => setIsFree(e.target.checked)}
              />
              Gratuito (sem preço, sem provedor)
            </label>
          </div>

          {readOnly ? null : (
            <Button type="submit" className="justify-self-start" disabled={save.isPending}>
              Salvar
            </Button>
          )}
        </form>
      </CardContent>
    </Card>
  );
}

function PriceRow({
  planId,
  price,
  readOnly,
}: {
  planId: string;
  price: AdminPlanPrice;
  readOnly: boolean;
}) {
  const [ref, setRef] = useState(price.providerPriceRef ?? "");
  const [amount, setAmount] = useState((price.amountCents / 100).toFixed(2).replace(".", ","));
  const save = useAdminMutation("Preço salvo.");
  const remove = useAdminMutation<{ providerRefs: ProviderRef[] }>("Preço excluído.");
  const [confirming, setConfirming] = useState(false);
  const path = `/api/admin/plans/${planId}/prices/${price.id}`;

  function submit() {
    const cents = toCents(amount);
    if (!cents) {
      toast.error("Informe um valor maior que zero.");
      return;
    }

    save.mutate({
      path,
      method: "PATCH",
      body: { amountCents: cents, providerPriceRef: ref.trim() || null },
    });
  }

  return (
    <TableRow>
      <TableCell>{PROVIDER_LABELS[price.provider as keyof typeof PROVIDER_LABELS] ?? price.provider}</TableCell>
      <TableCell>Por {INTERVAL_LABELS[price.interval]}</TableCell>
      <TableCell>
        <Input
          aria-label="Valor"
          className="w-28"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          readOnly={readOnly}
        />
        <p className="mt-1 text-xs text-muted-foreground">
          {formatMoney(price.amountCents, price.currency)}
        </p>
      </TableCell>
      <TableCell>
        {price.provider === "manual" ? (
          <span className="text-xs text-muted-foreground">
            Cobrança manual: marcada em Organizações.
          </span>
        ) : (
          <Input
            aria-label="Referência no provedor"
            placeholder="price_..."
            value={ref}
            onChange={(e) => setRef(e.target.value)}
            readOnly={readOnly}
          />
        )}
      </TableCell>
      <TableCell className="space-x-2 text-right">
        {readOnly ? null : (
          <>
            <Button size="sm" variant="outline" disabled={save.isPending} onClick={submit}>
              Salvar
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={save.isPending}
              onClick={() => save.mutate({ path, method: "PATCH", body: { active: !price.active } })}
            >
              {price.active ? "Desativar" : "Ativar"}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={remove.isPending}
              onClick={() => setConfirming(true)}
            >
              Excluir
            </Button>
            <ConfirmDialog
              open={confirming}
              title="Excluir preço"
              description="O preço some do plano. Se alguma assinatura o usa, a exclusão é recusada: desative-o."
              confirmLabel="Excluir preço"
              pending={remove.isPending}
              onCancel={() => setConfirming(false)}
              onConfirm={() =>
                remove.mutate(
                  { path, method: "DELETE" },
                  {
                    onSuccess: (result) => warnProviderRefs(result.providerRefs),
                    onSettled: () => setConfirming(false),
                  },
                )
              }
            />
          </>
        )}
      </TableCell>
    </TableRow>
  );
}

function NewPriceForm({ planId }: { planId: string }) {
  const [provider, setProvider] = useState<string>(billingProviderIds[0]);
  const [interval, setInterval] = useState<string>("month");
  const [amount, setAmount] = useState("");
  const create = useAdminMutation("Preço criado.");

  function submit(event: React.FormEvent) {
    event.preventDefault();
    const cents = toCents(amount);
    const parsed = planPriceSchema.safeParse({ provider, interval, amountCents: cents ?? 0 });

    if (!parsed.success) {
      toast.error(parsed.error.issues[0]?.message ?? "Dados inválidos.");
      return;
    }

    create.mutate(
      { path: `/api/admin/plans/${planId}/prices`, method: "POST", body: parsed.data },
      { onSuccess: () => setAmount("") },
    );
  }

  return (
    <form onSubmit={submit} className="grid gap-3 border-t border-border pt-4 sm:grid-cols-[1fr_1fr_1fr_auto] sm:items-end">
      <Select items={providerItems} value={provider} onValueChange={(v) => v && setProvider(v)}>
        <SelectTrigger aria-label="Provedor">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {providerItems.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select items={intervalItems} value={interval} onValueChange={(v) => v && setInterval(v)}>
        <SelectTrigger aria-label="Intervalo">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {intervalItems.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Input
        aria-label="Valor em reais"
        placeholder="99,00"
        value={amount}
        onChange={(e) => setAmount(e.target.value)}
      />
      <Button type="submit" disabled={create.isPending}>
        Adicionar preço
      </Button>
    </form>
  );
}

export function AdminPlanDetailPage() {
  const { id = "" } = useParams();
  const owner = useIsPlatformOwner();
  const query = useAdminQuery<{ plans: AdminPlan[] }>("/api/admin/plans");
  const plan = query.data?.plans.find((item) => item.id === id);

  return (
    <div className="max-w-4xl space-y-6">
      <Link to="/admin/planos" className="text-sm text-muted-foreground hover:text-foreground">
        ← Planos
      </Link>

      <QueryState {...query}>
        {plan ? (
          <>
            <PageTitle
              title={plan.name}
              description={`${plan.slug} · ${plan.tenants} ${plan.tenants === 1 ? "organização" : "organizações"}`}
            />
            {plan.tenants > 0 ? (
              <p className="flex flex-wrap items-center gap-2 text-sm">
                <span className="text-muted-foreground">Organizações:</span>
                <OrgList
                  organizations={plan.organizations}
                  more={plan.more}
                  moreHref={`/admin/tenants?plan=${plan.id}`}
                />
              </p>
            ) : null}
            {owner ? <PlanActions plan={plan} /> : null}
            <PlanForm key={plan.id + plan.name} plan={plan} readOnly={!owner} />

            {plan.isFree ? null : (
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">Preços</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <p className="text-sm text-muted-foreground">
                    Um preço por provedor e intervalo. A referência é o id do preço no provedor
                    (Stripe <code>price_...</code>); fica vazia até a cobrança ser ligada.
                  </p>
                  {plan.prices.length === 0 ? (
                    <p className="text-sm">Nenhum preço ainda.</p>
                  ) : (
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Provedor</TableHead>
                          <TableHead>Intervalo</TableHead>
                          <TableHead>Valor (R$)</TableHead>
                          <TableHead>Referência</TableHead>
                          <TableHead />
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {plan.prices.map((price) => (
                          <PriceRow
                            key={price.id + String(price.active) + price.amountCents}
                            planId={plan.id}
                            price={price}
                            readOnly={!owner}
                          />
                        ))}
                      </TableBody>
                    </Table>
                  )}
                  {owner ? <NewPriceForm planId={plan.id} /> : null}
                </CardContent>
              </Card>
            )}
          </>
        ) : query.data ? (
          <p className="text-sm text-muted-foreground">Plano não encontrado.</p>
        ) : null}
      </QueryState>
    </div>
  );
}
