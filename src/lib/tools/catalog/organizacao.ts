import { z } from "zod";
import {
  INVOICE_STATUS_LABELS,
  type InvoiceStatus,
  PAYMENT_METHOD_LABELS,
  type PaymentMethod,
  SUBSCRIPTION_STATUS_LABELS,
  type subscriptionStatusList,
} from "@/lib/billing/constants";
import { auditActionLabel, auditViaLabel } from "@/lib/constants/audit-labels";
import { defineTool } from "@/lib/tools/define-tool";
import { freeText, pageField } from "@/lib/tools/fields";
import { maskDocument, ok, pageOf, routePage, thirdParty } from "@/lib/tools/outcome";

/** A organização, a assinatura dela com a plataforma e a trilha de auditoria. Só consulta. */

const TENANT_STATUSES: Record<string, string> = {
  active: "ativa",
  suspended: "suspensa",
  deleting: "em exclusão",
  deleted: "excluída",
};
const ACCESS_MODES: Record<string, string> = {
  full: "completo",
  read_only: "somente leitura",
  locked: "bloqueado",
};

export const lerOrganizacao = defineTool({
  name: "ler_organizacao",
  set: "organizacao",
  category: "read",
  permission: null,
  title: "Ler organização",
  description:
    "Mostra a organização: nome, identificador no portal, situação, modo de acesso e se exige verificação em duas etapas. Não altera nada.",
  input: {},
  routes: { organizacao: { method: "GET", path: "/api/tenant" } },
  async execute(ctx) {
    const response = await ctx.call("organizacao");
    if (!response.ok) return response.failure;
    const { tenant } = response.data as { tenant: Record<string, unknown> };

    return ok({
      nome: tenant.name,
      identificador: tenant.slug,
      situacao: TENANT_STATUSES[String(tenant.status)] ?? tenant.status,
      acesso: ACCESS_MODES[String(tenant.accessMode)] ?? tenant.accessMode,
      exige_duas_etapas: tenant.require2fa,
    });
  },
});

type SubscriptionStatus = (typeof subscriptionStatusList)[number];

type SubscriptionAnswer = {
  subscription: {
    status: string;
    plan: { name: string; isFree: boolean };
    billingMode: "manual" | "provider";
    paid: boolean;
    trialEndsAt: string | null;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    graceUntil: string | null;
    pendingPlan: { name: string } | null;
  } | null;
  profile: { legalName: string; document: string; documentType: string } | null;
};

export const lerAssinatura = defineTool({
  name: "ler_assinatura",
  set: "organizacao",
  category: "read",
  permission: "billing:read",
  title: "Ler assinatura",
  description:
    "Mostra a assinatura da organização: plano, situação, prazos e os dados de cobrança com o documento mascarado. Não traz e-mail nem endereço de cobrança, e não altera nada.",
  input: {},
  routes: { assinatura: { method: "GET", path: "/api/billing/subscription" } },
  async execute(ctx) {
    const response = await ctx.call("assinatura");
    if (!response.ok) return response.failure;
    const { subscription, profile } = response.data as SubscriptionAnswer;
    // Formato inesperado é falha, nunca "sem assinatura".
    if (subscription === undefined) throw new Error("A resposta da rota não traz a assinatura");

    return ok({
      assinatura: subscription && {
        plano: subscription.plan.name,
        plano_gratuito: subscription.plan.isFree,
        situacao:
          SUBSCRIPTION_STATUS_LABELS[subscription.status as SubscriptionStatus] ?? subscription.status,
        cobranca: subscription.billingMode === "manual" ? "manual" : "pelo provedor de pagamento",
        paga: subscription.paid,
        fim_do_teste: subscription.trialEndsAt,
        fim_do_periodo: subscription.currentPeriodEnd,
        cancela_no_fim_do_periodo: subscription.cancelAtPeriodEnd,
        carencia_ate: subscription.graceUntil,
        troca_agendada_para: subscription.pendingPlan?.name ?? null,
      },
      dados_de_cobranca: profile && {
        nome_ou_razao_social: profile.legalName,
        tipo_de_documento: profile.documentType?.toUpperCase(),
        documento: maskDocument(profile.document),
      },
    });
  },
});

const INVOICE_PAGE = 20;
/** O corte de `listInvoices`: a rota não diz se há mais antigas. */
const INVOICE_CAP = 50;

export const listarFaturas = defineTool({
  name: "listar_faturas",
  set: "organizacao",
  category: "read",
  permission: "billing:read",
  title: "Listar faturas",
  description:
    "Lista as faturas da assinatura da organização, 20 por página, até as 50 mais recentes: valor, situação, forma de pagamento e datas. Não traz link, Pix nem boleto.",
  input: { pagina: pageField() },
  routes: { faturas: { method: "GET", path: "/api/billing/invoices" } },
  async execute(ctx, args) {
    const response = await ctx.call("faturas");
    if (!response.ok) return response.failure;

    const page = pageOf(
      response.data,
      "invoices",
      args.pagina,
      (invoice) => ({
        // Em unidades da moeda: em centavos o modelo erra a conta.
        valor: (Number(invoice.amountCents) / 100).toFixed(2),
        moeda: invoice.currency,
        situacao: INVOICE_STATUS_LABELS[invoice.status as InvoiceStatus] ?? invoice.status,
        forma: PAYMENT_METHOD_LABELS[invoice.paymentMethod as PaymentMethod] ?? null,
        vencimento: invoice.dueAt,
        pago_em: invoice.paidAt,
        periodo_inicio: invoice.periodStart,
        periodo_fim: invoice.periodEnd,
        criada_em: invoice.createdAt,
      }),
      INVOICE_PAGE,
    );
    return ok(
      page.total < INVOICE_CAP
        ? page
        : { ...page, observacao: "Só as 50 mais recentes: pode haver faturas mais antigas." },
    );
  },
});

const ACTOR_TYPES: Record<string, string> = {
  user: "equipe",
  platform: "suporte da plataforma",
  portal_user: "cliente no portal",
  system: "sistema",
};

export const listarAuditoria = defineTool({
  name: "listar_auditoria",
  set: "organizacao",
  category: "read",
  permission: "audit:read",
  title: "Listar auditoria",
  description:
    "Lista o registro de auditoria da organização, do mais novo ao mais antigo, 25 por página: ação, quando, quem fez e sobre o quê. Não traz os detalhes internos, e não altera nada.",
  input: {
    acao: freeText("Começo do código da ação, como customer. ou billing.", 60).optional(),
    origem: z
      .enum(["mcp", "assistant", "agent"])
      .optional()
      .describe("Só o feito por assistente externo (mcp), pelo chat (assistant) ou por agente (agent)."),
    pagina: pageField(),
  },
  routes: { auditoria: { method: "GET", path: "/api/audit" } },
  async execute(ctx, args) {
    const response = await ctx.call("auditoria", {
      query: { action: args.acao, via: args.origem, page: args.pagina },
    });
    if (!response.ok) return response.failure;

    // `metadata` fica de fora, por ser de forma livre; o id do alvo, porque a tela não o mostra. O nome
    // da conta e o do aplicativo são escritos por quem os declara, inclusive quem já saiu da equipe.
    const page = routePage(response.data, args.pagina, (entry) => ({
      acao: entry.action,
      descricao: auditActionLabel(String(entry.action)),
      quando: entry.createdAt,
      tipo_de_autor: ACTOR_TYPES[String(entry.actorType)] ?? entry.actorType,
      ...(entry.support ? { pelo_suporte: true } : {}),
      ...(entry.via ? { origem: auditViaLabel(String(entry.via)) } : {}),
      alvo: entry.targetType,
      third_party_content: { autor: entry.actorName ?? null, aplicativo: entry.app ?? null },
    }));
    return ok({ ...page, aviso: thirdParty(null).aviso });
  },
});

export const ORGANIZACAO = [lerOrganizacao, lerAssinatura, listarFaturas, listarAuditoria];
