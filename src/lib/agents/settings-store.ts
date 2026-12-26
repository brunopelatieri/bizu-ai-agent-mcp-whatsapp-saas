import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { type Tx, withTenant } from "@/db/rls";
import { agentTenantSetting, platformSetting } from "@/db/schema";
import { AGENT_TERMS_VERSION } from "@/lib/agents/terms";
import { BASE_TOOL_SET, getToolCatalog } from "@/lib/agents/tool-catalog";
import { auditInTransaction } from "@/lib/audit";
import { AGENT_AUTO_REPLY_FEATURE, AGENT_AUTOMATION_FEATURE } from "@/lib/billing/constants";
import { hasFeature } from "@/lib/billing/features";
import type { AgentSettings, UpdateAgentSettingsInput } from "@/lib/schemas/agent";
import { TenantRuleError } from "@/lib/tenant/errors";

/**
 * Único leitor e escritor de `agent_tenant_setting`: o **teto** da organização (A36). Só o owner
 * escreve. Tudo o que liga ou alarga pede a senha; desligar e apertar não pedem. Lê também a chave
 * `agents` de `platform_setting`; a tela que a escreve entra com a AG6.
 */

export type SettingsActor = { userId: string; ip: string | null };

type Row = typeof agentTenantSetting.$inferSelect;

const DEFAULTS = {
  enabled: false,
  toolSets: [BASE_TOOL_SET],
  writeEnabled: false,
  deleteEnabled: false,
  personalDataEnabled: false,
  automationEnabled: false,
  autoReplyEnabled: false,
  monthlyBudgetMicroUsd: null as number | null,
};

const SWITCHES = [
  "enabled",
  "writeEnabled",
  "deleteEnabled",
  "personalDataEnabled",
  "automationEnabled",
  "autoReplyEnabled",
] as const;

async function readRow(tx: Tx, tenantId: string): Promise<Row | undefined> {
  const [row] = await tx
    .select()
    .from(agentTenantSetting)
    .where(eq(agentTenantSetting.tenantId, tenantId));

  return row;
}

function toSettings(row: Row | undefined): AgentSettings {
  const source = row ?? { ...DEFAULTS, termsVersion: null, termsAcceptedBy: null, termsAcceptedAt: null };

  return {
    enabled: source.enabled,
    toolSets: source.toolSets,
    writeEnabled: source.writeEnabled,
    deleteEnabled: source.deleteEnabled,
    personalDataEnabled: source.personalDataEnabled,
    automationEnabled: source.automationEnabled,
    autoReplyEnabled: source.autoReplyEnabled,
    monthlyBudgetMicroUsd: source.monthlyBudgetMicroUsd,
    terms: source.termsAcceptedAt
      ? {
          version: source.termsVersion ?? "",
          acceptedAt: source.termsAcceptedAt.toISOString(),
          acceptedBy: source.termsAcceptedBy,
        }
      : null,
  };
}

export async function readAgentSettings(tenantId: string): Promise<AgentSettings> {
  return withTenant(tenantId, async (tx) => toSettings(await readRow(tx, tenantId)));
}

/** A organização ligou os agentes? Sem linha, não. */
export async function agentsEnabledFor(tenantId: string): Promise<boolean> {
  return (await readAgentSettings(tenantId)).enabled;
}

const PLATFORM_KEY = "agents";

/**
 * O freio de emergência da plataforma (`{ enabled }`). Ligado por padrão: sem linha ou sem o campo, o que
 * vale é `AGENTS_ENABLED`. Valor malformado desliga: quem mexeu ali queria parar.
 */
export async function platformAgentsEnabled(): Promise<boolean> {
  const [row] = await getDb()
    .select({ value: platformSetting.value })
    .from(platformSetting)
    .where(eq(platformSetting.key, PLATFORM_KEY));
  if (!row) return true;
  if (typeof row.value !== "object" || row.value === null) return false;

  return !("enabled" in row.value) || row.value.enabled === true;
}

/** O que a mudança liga ou alarga. Vazio: só aperta, e não pede a senha. */
export function widenedBy(current: AgentSettings, patch: UpdateAgentSettingsInput): string[] {
  const widened: string[] = SWITCHES.filter((key) => patch[key] === true && !current[key]);

  if (patch.toolSets?.some((set) => !current.toolSets.includes(set))) widened.push("toolSets");

  const budget = patch.monthlyBudgetMicroUsd;
  const before = current.monthlyBudgetMicroUsd;
  if (budget !== undefined && before !== null && (budget === null || budget > before)) {
    widened.push("monthlyBudgetMicroUsd");
  }

  return widened;
}

const invalid = (code: string, message: string) => new TenantRuleError(400, code, message);

export const identityRequired = () =>
  new TenantRuleError(403, "IDENTITY_REQUIRED", "Confirme sua senha para ligar ou ampliar.");

/** A feature do plano só é exigida para **ligar**: o que já estava ligado não trava o resto. */
async function assertAllowed(
  tenantId: string,
  patch: UpdateAgentSettingsInput,
  current: AgentSettings,
) {
  const known = new Set(getToolCatalog().sets.map((set) => set.id));

  if (patch.toolSets?.some((set) => !known.has(set))) {
    throw invalid("AGENT_TOOL_SET_UNKNOWN", "Há um conjunto de ferramentas desconhecido.");
  }

  const needed = [
    ["automationEnabled", AGENT_AUTOMATION_FEATURE],
    ["autoReplyEnabled", AGENT_AUTO_REPLY_FEATURE],
  ] as const;

  for (const [key, feature] of needed) {
    if (patch[key] && !current[key] && !(await hasFeature(tenantId, feature))) {
      throw new TenantRuleError(403, "FEATURE_NOT_IN_PLAN", "Seu plano não inclui este recurso.");
    }
  }
}

/**
 * Grava o teto. `confirm` confere a senha e é chamado **só** quando a mudança alarga, antes de abrir a
 * transação; dentro dela a conta é refeita sobre a linha travada, e uma mudança que passou a alargar
 * sem confirmação é recusada.
 */
export async function updateAgentSettings(
  tenantId: string,
  patch: UpdateAgentSettingsInput,
  actor: SettingsActor,
  confirm: () => Promise<void>,
): Promise<AgentSettings> {
  const before = await readAgentSettings(tenantId);
  await assertAllowed(tenantId, patch, before);

  const widening = widenedBy(before, patch).length > 0;
  if (widening) await confirm();

  return withTenant(tenantId, async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`agents:settings:${tenantId}`}, 0))`,
    );

    const row = await readRow(tx, tenantId);
    const current = toSettings(row);
    if (!widening && widenedBy(current, patch).length > 0) throw identityRequired();

    // Ligar exige o termo na versão vigente: o aceito antes, ou o aceito agora.
    const accepting = patch.acceptTermsVersion !== undefined;
    if (accepting && patch.acceptTermsVersion !== AGENT_TERMS_VERSION) {
      throw new TenantRuleError(
        409,
        "STALE_LEGAL_VERSION",
        "O termo foi atualizado. Recarregue a página e leia a versão nova.",
      );
    }
    const turningOn = patch.enabled === true && !current.enabled;
    if (turningOn && !accepting && current.terms?.version !== AGENT_TERMS_VERSION) {
      throw invalid("AGENT_TERMS_REQUIRED", "Aceite o termo para ligar os agentes.");
    }

    const { identity: _identity, acceptTermsVersion: _terms, ...changes } = patch;
    if (changes.toolSets) {
      changes.toolSets = [...new Set([BASE_TOOL_SET, ...changes.toolSets])];
    }

    const values = {
      ...changes,
      ...(accepting && {
        termsVersion: AGENT_TERMS_VERSION,
        termsAcceptedBy: actor.userId,
        termsAcceptedAt: new Date(),
      }),
      updatedBy: actor.userId,
      updatedAt: new Date(),
    };

    // Sem `ON CONFLICT`: o Postgres confere o `CHECK` na linha proposta antes de achar o conflito, e
    // a proposta não repete o termo já aceito. A trava acima impede duas criações.
    if (row) {
      await tx.update(agentTenantSetting).set(values).where(eq(agentTenantSetting.tenantId, tenantId));
    } else {
      await tx.insert(agentTenantSetting).values({ tenantId, ...values });
    }

    const after = toSettings(await readRow(tx, tenantId));
    await auditInTransaction(tx, "agent.setting_updated", {
      actor: { id: actor.userId },
      tenantId,
      target: { type: "organization", id: tenantId },
      metadata: {
        changed: changedKeys(current, after).join(","),
        widened: widenedBy(current, patch).join(","),
      },
      ip: actor.ip,
    });

    return after;
  });
}

function changedKeys(before: AgentSettings, after: AgentSettings) {
  return (Object.keys(after) as Array<keyof AgentSettings>).filter(
    (key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]),
  );
}

/** Desliga tudo, sem pedir senha. Rota própria, aberta em somente leitura. */
export async function disableAgents(tenantId: string, actor: SettingsActor): Promise<AgentSettings> {
  return updateAgentSettings(
    tenantId,
    {
      enabled: false,
      writeEnabled: false,
      deleteEnabled: false,
      personalDataEnabled: false,
      automationEnabled: false,
      autoReplyEnabled: false,
    },
    actor,
    async () => {
      throw identityRequired();
    },
  );
}
