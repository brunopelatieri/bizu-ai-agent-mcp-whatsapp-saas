import { and, eq, isNull } from "drizzle-orm";
import { type Tx, withTenant } from "@/db/rls";
import { aiNoticeAcceptance, aiTenantSetting } from "@/db/schema";
import type { AiTenantSettingRow } from "@/db/schema/ai";
import {
  NOTICE_VERSION,
  PLATFORM_NOTICE_VERSION,
  PORTAL_NOTICE_VERSION,
  portalNoticeApproved,
  TERMS_VERSION,
} from "@/lib/ai-chat/terms";
import { isPortal, kindOf, personOf, type ThreadOwner, withOwner } from "@/lib/ai-chat/thread-store";
import { listCatalog } from "@/lib/ai/catalog";
import { AiError } from "@/lib/ai/errors";
import { listTenantKeys, platformKey } from "@/lib/ai/keys";
import { findAiProvider } from "@/lib/ai/registry";
import type { TenantModelPreferences } from "@/lib/ai/resolve";
import { hasPrice } from "@/lib/ai/usage";
import { type AuditEntry, auditInTransaction, hashIp } from "@/lib/audit";
import { AI_CHAT_FEATURE } from "@/lib/billing/constants";
import { hasFeature } from "@/lib/billing/features";
import type { UpdateAiSettings } from "@/lib/schemas/ai-chat";
import { TenantRuleError } from "@/lib/tenant/errors";

/** Único leitor e escritor de `ai_tenant_setting` e de `ai_notice_acceptance` (exceto a LGPD). */

export type AiSettingRow = Omit<AiTenantSettingRow, "updatedAt" | "updatedBy">;

/** Organização que nunca mexeu na configuração: tudo desligado. */
const untouched = (tenantId: string): AiSettingRow => ({
  tenantId,
  enabled: false,
  termsVersion: null,
  termsAcceptedBy: null,
  termsAcceptedAt: null,
  sets: ["basico"],
  personalDataEnabled: false,
  writeEnabled: false,
  deleteEnabled: false,
  defaultModelId: null,
  modelChoiceEnabled: true,
  instructions: "",
  portalEnabled: false,
  portalInstructions: "",
  portalModelId: null,
  portalDailyPerCustomer: 20,
  portalMonthlyCap: null,
});

const readIn = async (tx: Tx, tenantId: string): Promise<AiSettingRow> => {
  const [row] = await tx
    .select()
    .from(aiTenantSetting)
    .where(eq(aiTenantSetting.tenantId, tenantId));

  return row ?? untouched(tenantId);
};

export const readSettings = (tenantId: string) =>
  withTenant(tenantId, (tx) => readIn(tx, tenantId));

/** Ligado **e** com o termo vigente: texto novo desliga o chat até o owner aceitar de novo. */
export const isOn = (setting: AiSettingRow) =>
  setting.enabled && setting.termsVersion === TERMS_VERSION;

/** A configuração, se o assistente pode ser usado agora; senão `AI_DISABLED`. Falha fechada. */
export async function assertChatOn(tenantId: string): Promise<AiSettingRow> {
  if (!(await hasFeature(tenantId, AI_CHAT_FEATURE))) throw new AiError("AI_DISABLED");

  const setting = await readSettings(tenantId);
  if (!isOn(setting)) throw new AiError("AI_DISABLED");

  return setting;
}

export async function chatIsOn(tenantId: string): Promise<boolean> {
  return (await hasFeature(tenantId, AI_CHAT_FEATURE)) && isOn(await readSettings(tenantId));
}

/**
 * O assistente do portal: o da organização ligado, mais o interruptor próprio e o aviso ao cliente
 * aprovado (`terms.ts`). Falha fechada em qualquer um deles.
 */
export const isPortalOn = (setting: AiSettingRow) =>
  isOn(setting) && setting.portalEnabled && portalNoticeApproved();

/** A configuração, se o cliente pode conversar agora; `null`: para ele, o recurso não existe. */
export async function portalSetting(tenantId: string): Promise<AiSettingRow | null> {
  if (!(await hasFeature(tenantId, AI_CHAT_FEATURE))) return null;

  const setting = await readSettings(tenantId);
  return isPortalOn(setting) ? setting : null;
}

export async function modelPreferences(tenantId: string): Promise<TenantModelPreferences> {
  const { defaultModelId, portalModelId, modelChoiceEnabled } = await readSettings(tenantId);

  return { defaultModelId, portalModelId, allowModelChoice: modelChoiceEnabled };
}

/**
 * Os modelos de conversa do catálogo que rodam na equipe desta organização: ligados, de provedor
 * registrado e com chave. São as condições de `resolveModel`: com a chave própria, o preço não é
 * exigido; recusada, o modelo sai, porque ela não cai para a da plataforma. `null`: o `/admin`, que só
 * roda com a chave da plataforma.
 */
export async function selectableModels(tenantId: string | null) {
  const [catalog, keys] = await Promise.all([
    listCatalog(),
    tenantId === null ? [] : listTenantKeys(tenantId),
  ]);
  const own = new Map(keys.map(({ provider, status }) => [provider, status]));

  return catalog.flatMap((model) => {
    const provider = model.enabled && model.kind === "chat" ? findAiProvider(model.provider) : null;
    if (!provider) return [];

    const status = own.get(provider.id);
    if (status) return status === "active" ? [{ ...model, ownKey: true }] : [];
    return platformKey(provider) !== null && hasPrice(model) ? [{ ...model, ownKey: false }] : [];
  });
}

export async function assertSelectable(
  tenantId: string | null,
  modelId: string,
  { portal = false } = {},
) {
  const models = await selectableModels(tenantId);
  if (!models.some(({ id, portalAllowed }) => id === modelId && (!portal || portalAllowed))) {
    throw new TenantRuleError(400, "AI_MODEL_UNAVAILABLE", "Este modelo não está disponível.");
  }
}

export const termsRequired = () =>
  new TenantRuleError(409, "AI_TERMS_REQUIRED", "Leia e aceite o termo para ligar.");

export const identityRequired = () =>
  new TenantRuleError(400, "IDENTITY_REQUIRED", "Informe sua senha para ligar ou liberar.");

type Actor = { actor: { id: string }; ip?: string };

export type SettingsChanges = Omit<UpdateAiSettings, "identity" | "acceptTerms">;

/**
 * Grava só os campos recebidos. `termsAccepted`: a rota já conferiu o termo vigente e a identidade;
 * `identified`: só a identidade. Sem eles, `enabled`, `personalDataEnabled`, `writeEnabled` e `portalEnabled` só passam
 * se **ainda** estão ligados, conferidos com a linha travada: outra sessão pode tê-los desligado depois da leitura
 * da rota.
 */
export async function saveSettings(
  tenantId: string,
  changes: SettingsChanges,
  { actor, ip }: Actor,
  { termsAccepted, identified }: { termsAccepted: boolean; identified: boolean },
): Promise<AiSettingRow> {
  return withTenant(tenantId, async (tx) => {
    await tx.insert(aiTenantSetting).values({ tenantId }).onConflictDoNothing();
    const enabling = changes.enabled && !termsAccepted;
    const releasing =
      !identified &&
      (changes.personalDataEnabled || changes.writeEnabled || changes.portalEnabled);
    if (enabling || releasing) {
      const [current] = await tx
        .select()
        .from(aiTenantSetting)
        .where(eq(aiTenantSetting.tenantId, tenantId))
        .for("update");
      if (enabling && !(current && isOn(current))) throw termsRequired();
      const stillOn =
        (!changes.personalDataEnabled || current?.personalDataEnabled) &&
        (!changes.writeEnabled || current?.writeEnabled) &&
        (!changes.portalEnabled || current?.portalEnabled);
      if (releasing && !stillOn) throw identityRequired();
    }
    await tx
      .update(aiTenantSetting)
      .set({
        ...changes,
        updatedBy: actor.id,
        ...(termsAccepted && {
          termsVersion: TERMS_VERSION,
          termsAcceptedBy: actor.id,
          termsAcceptedAt: new Date(),
        }),
      })
      .where(eq(aiTenantSetting.tenantId, tenantId));

    const base = { actor, ip, tenantId, target: { type: "ai_tenant_setting", id: tenantId } };
    if (termsAccepted) {
      await auditInTransaction(tx, "ai.terms_accepted", {
        ...base,
        metadata: { version: TERMS_VERSION },
      });
    }
    const after = await readIn(tx, tenantId);
    await auditInTransaction(tx, "ai.setting_updated", { ...base, metadata: summary(changes, after) });

    return after;
  });
}

/** Só o que mudou e os estados: o texto das instruções nunca vai para a auditoria. */
const summary = (changes: SettingsChanges, after: AiSettingRow): AuditEntry["metadata"] => ({
  changed: Object.entries(changes)
    .filter(([, value]) => value !== undefined)
    .map(([key]) => key)
    .sort()
    .join(","),
  enabled: after.enabled,
  modelChoiceEnabled: after.modelChoiceEnabled,
  defaultModelId: after.defaultModelId,
  sets: after.sets.join(","),
  personalData: after.personalDataEnabled,
  writeEnabled: after.writeEnabled,
  portalEnabled: after.portalEnabled,
  portalModelId: after.portalModelId,
  portalDailyPerCustomer: after.portalDailyPerCustomer,
  portalMonthlyCap: after.portalMonthlyCap,
});

/** Desligar não pede senha nem plano em dia. Desligar o desligado não muda nada nem audita. */
export async function disableChat(tenantId: string, { actor, ip }: Actor) {
  await withTenant(tenantId, async (tx) => {
    const current = await readIn(tx, tenantId);
    if (!current.enabled) return;

    await tx
      .update(aiTenantSetting)
      .set({ enabled: false, updatedBy: actor.id })
      .where(eq(aiTenantSetting.tenantId, tenantId));
    await auditInTransaction(tx, "ai.setting_updated", {
      actor,
      ip,
      tenantId,
      target: { type: "ai_tenant_setting", id: tenantId },
      metadata: { changed: "enabled", enabled: false },
    });
  });
}

const NOTICES = {
  tenant: NOTICE_VERSION,
  platform: PLATFORM_NOTICE_VERSION,
  portal: PORTAL_NOTICE_VERSION,
};

/** O aviso vigente: um na equipe, um no `/admin` e um no portal. */
export const noticeVersionOf = (owner: ThreadOwner) => NOTICES[kindOf(owner)];

const samePerson = (owner: ThreadOwner) =>
  isPortal(owner)
    ? eq(aiNoticeAcceptance.portalUserId, owner.portalUserId)
    : eq(aiNoticeAcceptance.userId, owner.userId);

const currentNotice = (owner: ThreadOwner) =>
  and(
    eq(aiNoticeAcceptance.scope, kindOf(owner)),
    owner.tenantId === null
      ? isNull(aiNoticeAcceptance.tenantId)
      : eq(aiNoticeAcceptance.tenantId, owner.tenantId),
    samePerson(owner),
    eq(aiNoticeAcceptance.version, noticeVersionOf(owner)),
  );

export async function noticeAccepted(owner: ThreadOwner): Promise<boolean> {
  const rows = await withOwner(owner, (tx) =>
    tx
      .select({ id: aiNoticeAcceptance.id })
      .from(aiNoticeAcceptance)
      .where(currentNotice(owner))
      .limit(1),
  );

  return rows.length > 0;
}

/**
 * Aceite por pessoa, escopo **e** organização (C33): o de uma não vale na outra, no `/admin` nem no portal. Aceitar
 * de novo não muda nada.
 */
export async function acceptNotice(owner: ThreadOwner, ip: string | undefined) {
  await withOwner(owner, (tx) =>
    tx
      .insert(aiNoticeAcceptance)
      .values({
        scope: kindOf(owner),
        tenantId: owner.tenantId,
        ...personOf(owner),
        version: noticeVersionOf(owner),
        ipHash: ip && ip !== "unknown" ? hashIp(ip) : null,
      })
      .onConflictDoNothing(),
  );
}
