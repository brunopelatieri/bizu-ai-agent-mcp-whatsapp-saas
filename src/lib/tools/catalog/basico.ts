import { roleLabel } from "@/lib/auth/permissions";
import type { MeResponse } from "@/lib/auth/types";
import type { ChannelStatus, ChannelType } from "@/lib/channels/types";
import { CUSTOM_FIELD_TYPE_LABELS, type CustomFieldType } from "@/lib/crm/constants";
import { defineTool } from "@/lib/tools/define-tool";
import { toolError } from "@/lib/tools/errors";
import { pageField } from "@/lib/tools/fields";
import { ok, pageOf, thirdParty } from "@/lib/tools/outcome";
import type { Outcome, ToolContext } from "@/lib/tools/types";

/**
 * O conjunto que toda conexão tem, sempre ligado: onde a pessoa está, o que pode e as listas que as
 * outras ferramentas usam. Nada daqui é dado pessoal de cliente. Ferramenta nova aqui aparece em toda
 * conexão viva no dia do deploy, sem novo consentimento: só entra o que respeita isso.
 */

const ME = { method: "GET", path: "/api/me" } as const;

const BLOCKED_STATES: Record<string, string> = {
  suspended: "A organização está suspensa.",
  locked: "O acesso à organização está bloqueado.",
};

type Found = { tenant: MeResponse["tenants"][number]; me: MeResponse } | { failure: Outcome };

/**
 * `GET /api/me` responde a quem está sem organização, suspenso ou sem o segundo fator, porque é o que a
 * tela usa para dizer isso. Aqui, as mesmas recusas de `requireTenant`.
 */
async function loadMe(ctx: ToolContext<"eu">): Promise<Found> {
  const response = await ctx.call("eu");
  if (!response.ok) return { failure: response.failure };

  const me = response.data as MeResponse;
  const tenant = me.tenants.find(({ id }) => id === ctx.principal.tenantId);
  if (!tenant || me.user.activeTenant?.id !== tenant.id) {
    return { failure: toolError("sem_permissao", { motivo: "A pessoa não faz parte da organização." }) };
  }
  const blocked =
    BLOCKED_STATES[tenant.status] ??
    BLOCKED_STATES[me.billing?.state ?? ""] ??
    (tenant.status === "active" ? null : "A organização não está ativa.");
  if (blocked) return { failure: toolError("organizacao_bloqueada", { motivo: blocked }) };
  if (me.security.tenantRequires2fa) {
    const motivo = "A organização exige verificação em duas etapas, e a pessoa ainda não a ligou.";
    return { failure: toolError("organizacao_bloqueada", { motivo }) };
  }
  return { tenant, me };
}

export const contextoDaConexao = defineTool({
  name: "contexto_da_conexao",
  set: "basico",
  category: "read",
  permission: null,
  title: "Contexto da conexão",
  description:
    "Chame primeiro. Diz a organização, o papel da pessoa, o aplicativo, o que esta conexão pode fazer e as áreas ligadas.",
  input: {},
  routes: { eu: ME },
  async execute(ctx) {
    const found = await loadMe(ctx);
    if ("failure" in found) return found.failure;
    const { locks, sets } = ctx.access;
    // Sem id nem e-mail: o que sai daqui vai para o fornecedor do assistente.
    return ok({
      organizacao: found.tenant.name,
      papel: roleLabel(found.tenant.role),
      aplicativo: ctx.principal.app ?? null,
      pode: { consultar: true, editar: locks.write, pedir_exclusao: locks.delete },
      areas: sets,
    });
  },
});

const BILLING_LABELS: Record<string, string> = {
  active: "ativa",
  trialing: "em período de teste",
  past_due: "pagamento pendente",
  read_only: "somente leitura",
};

export const lerPlanoEUso = defineTool({
  name: "ler_plano_e_uso",
  set: "basico",
  category: "read",
  permission: null,
  title: "Ler plano e uso",
  description:
    "Mostra a situação da assinatura e os avisos de prazo. Com permissão de ver a assinatura, traz também o plano, os recursos, os limites (o que não aparece é ilimitado) e o uso do mês. Não altera nada.",
  input: {},
  routes: { eu: ME },
  async execute(ctx) {
    const found = await loadMe(ctx);
    if ("failure" in found) return found.failure;
    const { billing, features, limits, usage, permissions } = found.me;
    const trialing = billing?.state === "trialing";
    // O que a tela mostra a qualquer pessoa da equipe é só o aviso do topo (`BillingBanner`).
    const notice = {
      situacao: BILLING_LABELS[billing?.state ?? ""] ?? billing?.state ?? "sem assinatura",
      ...(trialing
        ? { plano_em_teste: billing.plan?.name ?? null, dias_de_teste: billing.trialDaysLeft }
        : {}),
      ...(billing?.state === "past_due" ? { carencia_ate: billing.graceUntil } : {}),
    };
    if (!permissions.includes("billing:read")) {
      return ok({
        ...notice,
        observacao: "Plano, limites e uso pedem a permissão de ver a assinatura.",
      });
    }
    return ok({ ...notice, plano: billing?.plan?.name ?? null, recursos: features, limites: limits, uso: usage });
  },
});

export const listarEquipe = defineTool({
  name: "listar_equipe",
  set: "basico",
  category: "read",
  permission: null,
  title: "Listar equipe",
  description:
    "Lista as pessoas da equipe da organização: nome e papel. Não traz e-mail, telefone nem convites, e não altera nada.",
  input: { pagina: pageField() },
  routes: { equipe: { method: "GET", path: "/api/team" } },
  async execute(ctx, args) {
    const response = await ctx.call("equipe");
    if (!response.ok) return response.failure;
    return ok(
      pageOf(response.data, "members", args.pagina, ({ name, role }) => ({
        nome: name,
        papel: roleLabel(String(role)),
      })),
    );
  },
});

export const listarEtiquetas = defineTool({
  name: "listar_etiquetas",
  set: "basico",
  category: "read",
  permission: "customer:read",
  title: "Listar etiquetas",
  description:
    "Lista as etiquetas de clientes da organização: id, nome, cor e em quantos clientes cada uma está. Não altera nada.",
  input: { pagina: pageField() },
  routes: { etiquetas: { method: "GET", path: "/api/tags" } },
  async execute(ctx, args) {
    const response = await ctx.call("etiquetas");
    if (!response.ok) return response.failure;
    const page = pageOf(response.data, "tags", args.pagina, ({ id, name, color, usage }) => ({
      id,
      cor: color,
      uso: usage,
      // A importação cria etiqueta com o texto da planilha.
      third_party_content: { nome: name },
    }));
    return ok({ ...page, aviso: thirdParty(null).aviso });
  },
});

export const listarCamposAdicionais = defineTool({
  name: "listar_campos_adicionais",
  set: "basico",
  category: "read",
  permission: "customer:read",
  title: "Listar campos adicionais",
  description:
    "Lista os campos adicionais do cadastro de clientes: id, rótulo, tipo e opções. Traz só as definições, nunca o que está preenchido. Não altera nada.",
  input: { pagina: pageField() },
  routes: { campos: { method: "GET", path: "/api/custom-fields" } },
  async execute(ctx, args) {
    const response = await ctx.call("campos");
    if (!response.ok) return response.failure;
    return ok(
      pageOf(response.data, "fields", args.pagina, ({ id, label, type, options }) => ({
        id,
        rotulo: label,
        tipo: CUSTOM_FIELD_TYPE_LABELS[type as CustomFieldType] ?? type,
        ...(Array.isArray(options) && options.length > 0
          ? { opcoes: options.map((option) => ({ valor: option.value, rotulo: option.label })) }
          : {}),
      })),
    );
  },
});

const CHANNEL_TYPES: Record<ChannelType, string> = {
  whatsapp_cloud: "WhatsApp oficial",
  whatsapp_qr: "WhatsApp por QR Code",
};
const CHANNEL_STATUSES: Record<ChannelStatus, string> = {
  connected: "conectado",
  connecting: "conectando",
  disconnected: "desconectado",
  error: "com erro",
  disabled: "desativado",
};

export const listarNumerosDeWhatsapp = defineTool({
  name: "listar_numeros_de_whatsapp",
  set: "basico",
  category: "read",
  permission: "channel:read",
  title: "Listar números de WhatsApp",
  description:
    "Lista os números de WhatsApp da organização: id, nome, tipo, situação e qual é o padrão. Não traz credencial nem QR Code, e não altera nada.",
  input: { pagina: pageField() },
  routes: { numeros: { method: "GET", path: "/api/channels" } },
  async execute(ctx, args) {
    const response = await ctx.call("numeros");
    if (!response.ok) return response.failure;
    return ok(
      pageOf(response.data, "channels", args.pagina, ({ id, name, type, status, isDefault }) => ({
        id,
        nome: name,
        tipo: CHANNEL_TYPES[type as ChannelType] ?? type,
        situacao: CHANNEL_STATUSES[status as ChannelStatus] ?? status,
        padrao: isDefault,
      })),
    );
  },
});

/** A ordem é a que o modelo lê: o contexto primeiro. */
export const BASICO = [
  contextoDaConexao,
  lerPlanoEUso,
  listarEquipe,
  listarEtiquetas,
  listarCamposAdicionais,
  listarNumerosDeWhatsapp,
];
