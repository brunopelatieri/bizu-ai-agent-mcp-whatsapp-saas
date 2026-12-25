import { z } from "zod";
import { roleLabel } from "@/lib/auth/permissions";
import {
  formatMoney,
  INTERVAL_LABELS,
  LIMIT_LABELS,
  type LimitMetric,
  type PriceInterval,
  SUBSCRIPTION_STATUS_LABELS,
} from "@/lib/billing/constants";
import { defineTool } from "@/lib/tools/define-tool";
import { freeText, idField, pageField } from "@/lib/tools/fields";
import { ok, pickList, thirdParty } from "@/lib/tools/outcome";

/**
 * O conjunto único da conexão da plataforma: só consulta, só o proprietário, com o 2FA ligado. Projeção
 * à mão, sem telefone, sessões, 2FA, motivo de banimento nem anotações da plataforma, e nada dos clientes
 * das organizações. Rota nova só com spec própria (`PLATFORM_READABLE`).
 */

type Row = Record<string, unknown>;

const STATES = {
  em_teste: ["trialing", "em teste"],
  ativa: ["active", "ativa"],
  pagamento_pendente: ["past_due", "pagamento pendente"],
  somente_leitura: ["read_only", "somente leitura"],
  bloqueada: ["locked", "bloqueada"],
} as const;
type StateFilter = keyof typeof STATES;
const stateLabel = (state: unknown) =>
  Object.values(STATES).find(([value]) => value === state)?.[1] ?? null;

const PLATFORM_ROLES: Record<string, string> = {
  platform_owner: "proprietário da plataforma",
  platform_support: "suporte da plataforma",
};

const { aviso } = thirdParty(null);
/** Nome e e-mail foram escritos por quem se cadastrou. O aviso sai uma vez, por fora da lista. */
const written = (content: unknown) => ({ third_party_content: content });

/** A página que a própria rota já cortou. */
function serverPage(data: unknown, page: number | undefined, project: (item: Row) => unknown) {
  const { items, total, pageSize } = data as { items: Row[]; total: number; pageSize: number };
  const pagina = page ?? 1;
  return {
    aviso,
    itens: items.map(project),
    pagina,
    total,
    tem_mais: pagina * pageSize < total,
  };
}

const account = ({ platformRole, banned, emailVerified }: Row) => ({
  papel_na_plataforma: PLATFORM_ROLES[String(platformRole)] ?? null,
  situacao: banned ? "banida" : "ativa",
  // À parte: com a confirmação desligada, o padrão, quase ninguém a tem, e a conta está ativa.
  email_confirmado: emailVerified,
});

export const lerResumoDaPlataforma = defineTool({
  name: "ler_resumo_da_plataforma",
  set: "plataforma",
  scope: "platform",
  category: "read",
  permission: null,
  title: "Ler resumo da plataforma",
  description:
    "Chame primeiro. Conta as organizações por situação, as contas, os testes que vencem em 7 dias, os planos ativos e as falhas de pagamento e de tarefas. Só consulta: nada aqui altera a plataforma.",
  input: {},
  routes: { resumo: { method: "GET", path: "/api/admin/overview" } },
  async execute(ctx) {
    const response = await ctx.call("resumo");
    if (!response.ok) return response.failure;
    const data = response.data as {
      tenants: Record<string, number>;
      tenantsTotal: number;
      users: { total: number; banned: number };
      trialsExpiringSoon: number;
      activePlans: number;
      failedWebhooks: number;
      deadJobs: number;
    };
    return ok({
      organizacoes: {
        total: data.tenantsTotal,
        por_situacao: Object.fromEntries(
          Object.values(STATES).map(([state, label]) => [label, data.tenants[state] ?? 0]),
        ),
      },
      contas: { total: data.users.total, banidas: data.users.banned },
      testes_que_vencem_em_7_dias: data.trialsExpiringSoon,
      planos_ativos: data.activePlans,
      avisos_de_pagamento_com_falha: data.failedWebhooks,
      tarefas_com_falha: data.deadJobs,
    });
  },
});

export const listarOrganizacoes = defineTool({
  name: "listar_organizacoes",
  set: "plataforma",
  scope: "platform",
  category: "read",
  permission: null,
  title: "Listar organizações",
  description:
    "Lista as organizações da plataforma: id, nome, situação, plano, fim do teste, pessoas na equipe e criação. Busca por nome e filtra por situação. Não altera nada.",
  input: {
    busca: freeText("Parte do nome", 100).optional(),
    situacao: z
      .enum(Object.keys(STATES) as [StateFilter, ...StateFilter[]])
      .optional()
      .describe("Só as que estão nesta situação"),
    pagina: pageField(),
  },
  routes: { organizacoes: { method: "GET", path: "/api/admin/tenants" } },
  async execute(ctx, { busca, situacao, pagina }) {
    const response = await ctx.call("organizacoes", {
      query: { q: busca, status: situacao && STATES[situacao][0], page: pagina },
    });
    if (!response.ok) return response.failure;
    return ok(
      serverPage(response.data, pagina, (item) => ({
        id: item.id,
        ...written({ nome: item.name }),
        situacao: stateLabel(item.state),
        plano: item.planName,
        teste_ate: item.trialEndsAt,
        pessoas_na_equipe: item.members,
        criada_em: item.createdAt,
      })),
    );
  },
});

export const lerOrganizacaoDaPlataforma = defineTool({
  name: "ler_organizacao_da_plataforma",
  set: "plataforma",
  scope: "platform",
  category: "read",
  permission: null,
  title: "Ler organização",
  description:
    "Mostra uma organização: situação, plano, assinatura, limites do plano e uso de cada um. Limite sem uso é o que não se conta por aqui, como o de clientes. Não altera nada.",
  input: { id: idField("Id da organização, de listar_organizacoes") },
  routes: {
    organizacao: { method: "GET", path: "/api/admin/tenants/:id", params: { id: "uuid" } },
  },
  async execute(ctx, { id }) {
    const response = await ctx.call("organizacao", { params: { id } });
    if (!response.ok) return response.failure;
    const { tenant, subscription, plan, members, limits, usage } = response.data as {
      tenant: Row;
      subscription: Row | null;
      plan: Row | null;
      members: unknown[];
      limits: Partial<Record<LimitMetric, number | null>>;
      usage: Partial<Record<LimitMetric, number>>;
    };
    return ok({
      id: tenant.id,
      ...thirdParty({ nome: tenant.name }),
      situacao: stateLabel(tenant.state),
      criada_em: tenant.createdAt,
      pessoas_na_equipe: members.length,
      plano: plan?.name ?? null,
      assinatura: subscription && {
        situacao:
          SUBSCRIPTION_STATUS_LABELS[subscription.status as keyof typeof SUBSCRIPTION_STATUS_LABELS] ??
          null,
        teste_ate: subscription.trialEndsAt,
        periodo_ate: subscription.currentPeriodEnd,
        carencia_ate: subscription.graceUntil,
        cancela_no_fim_do_periodo: subscription.cancelAtPeriodEnd,
        cobranca: subscription.billingMode === "provider" ? "automática" : "manual",
      },
      limites: (Object.keys(LIMIT_LABELS) as LimitMetric[])
        .filter((metric) => metric in limits || metric in usage)
        .map((metric) => ({
          recurso: LIMIT_LABELS[metric],
          limite: limits[metric] ?? "sem limite no plano",
          ...(metric in usage ? { uso: usage[metric] } : {}),
        })),
    });
  },
});

export const listarPlanos = defineTool({
  name: "listar_planos",
  set: "plataforma",
  scope: "platform",
  category: "read",
  permission: null,
  title: "Listar planos",
  description:
    "Lista os planos da plataforma: id, nome, se está ativo, preços, limites, recursos e quantas organizações usam cada um. Não altera nada.",
  input: {},
  routes: { planos: { method: "GET", path: "/api/admin/plans" } },
  async execute(ctx) {
    const response = await ctx.call("planos");
    if (!response.ok) return response.failure;
    const fields = ["id", "name", "isFree", "active", "limits", "features", "prices", "tenants"];
    return ok({
      planos: pickList(response.data, "plans", fields).map((plan) => ({
        id: plan.id,
        nome: plan.name,
        gratuito: plan.isFree,
        ativo: plan.active,
        organizacoes: plan.tenants,
        recursos: plan.features,
        limites: Object.fromEntries(
          Object.entries(plan.limits as Partial<Record<LimitMetric, number>>).map(([metric, limit]) => [
            LIMIT_LABELS[metric as LimitMetric] ?? metric,
            limit,
          ]),
        ),
        precos: (plan.prices as Row[]).map((price) => ({
          valor: formatMoney(Number(price.amountCents), String(price.currency)),
          intervalo: INTERVAL_LABELS[price.interval as PriceInterval] ?? null,
          cobranca: price.provider === "manual" ? "manual" : "automática",
          ativo: price.active,
        })),
      })),
    });
  },
});

export const listarUsuariosDaPlataforma = defineTool({
  name: "listar_usuarios_da_plataforma",
  set: "plataforma",
  scope: "platform",
  category: "read",
  permission: null,
  title: "Listar contas",
  description:
    "Lista as contas de quem usa a plataforma (proprietários e equipes): id, nome, e-mail, papel na plataforma, situação e organizações. Busca por nome ou e-mail. Não traz clientes das organizações nem telefone, e não altera nada.",
  input: { busca: freeText("Parte do nome ou do e-mail", 100).optional(), pagina: pageField() },
  routes: { contas: { method: "GET", path: "/api/admin/users" } },
  async execute(ctx, { busca, pagina }) {
    const response = await ctx.call("contas", { query: { q: busca, page: pagina } });
    if (!response.ok) return response.failure;
    return ok(
      serverPage(response.data, pagina, (item) => ({
        id: item.id,
        ...written({
          nome: item.name,
          email: item.email,
          organizacoes: (item.organizations as Row[]).map(({ name }) => name),
        }),
        ...account(item),
        ...(item.more ? { outras_organizacoes: item.more } : {}),
        criada_em: item.createdAt,
      })),
    );
  },
});

export const lerUsuarioDaPlataforma = defineTool({
  name: "ler_usuario_da_plataforma",
  set: "plataforma",
  scope: "platform",
  category: "read",
  permission: null,
  title: "Ler conta",
  description:
    "Mostra uma conta da plataforma: nome, e-mail, papel na plataforma, situação e o papel em cada organização, com a situação e o plano dela. Não traz telefone, sessões nem dados de segurança, e não altera nada.",
  input: { id: idField("Id da conta, de listar_usuarios_da_plataforma") },
  routes: { conta: { method: "GET", path: "/api/admin/users/:id", params: { id: "uuid" } } },
  async execute(ctx, { id }) {
    const response = await ctx.call("conta", { params: { id } });
    if (!response.ok) return response.failure;
    const { user, organizations } = response.data as { user: Row; organizations: Row[] };
    return ok({
      id: user.id,
      ...thirdParty({ nome: user.name, email: user.email }),
      ...account(user),
      criada_em: user.createdAt,
      organizacoes: organizations.map((item) => ({
        id: item.id,
        ...written({ nome: item.name }),
        papel: roleLabel(String(item.role)),
        situacao: stateLabel(item.state),
        plano: item.planName,
      })),
    });
  },
});

/** A ordem é a que o modelo lê: o resumo primeiro. */
export const PLATAFORMA = [
  lerResumoDaPlataforma,
  listarOrganizacoes,
  lerOrganizacaoDaPlataforma,
  listarPlanos,
  listarUsuariosDaPlataforma,
  lerUsuarioDaPlataforma,
];
