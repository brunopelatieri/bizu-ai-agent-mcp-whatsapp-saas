import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { jsonBodyLimit, MINUTE, validationError } from "@/api/guards";
import { blockWhileImpersonating } from "@/api/impersonation";
import { requirePermission, type TenantEnv } from "@/api/permissions";
import { clientKey, rateLimit } from "@/api/rate-limit";
import { handleTenantError } from "@/api/tenant-errors";
import { listActivity } from "@/lib/ai-chat/activity";
import { currentDefault, toOption } from "@/lib/ai-chat/models";
import { teamGuards } from "@/lib/ai-chat/routes/guards";
import { availableSets } from "@/lib/ai-chat/sets";
import {
  type AiSettingRow,
  assertSelectable,
  disableChat,
  identityRequired,
  isOn,
  readSettings,
  saveSettings,
  selectableModels,
  termsRequired,
} from "@/lib/ai-chat/settings-store";
import { ownerTerms, portalNoticeApproved, TERMS_VERSION } from "@/lib/ai-chat/terms";
import { AiError } from "@/lib/ai/errors";
import {
  monthlyMessageLimit,
  monthlyMessagesByPerson,
  monthlyMessagesUsed,
  monthlyPortalMessagesUsed,
  periodOf,
} from "@/lib/ai/usage-store";
import { AI_CHAT_FEATURE } from "@/lib/billing/constants";
import { hasFeature } from "@/lib/billing/features";
import { confirmIdentity } from "@/lib/lgpd/identity";
import {
  AI_TOOL_SETS,
  type AiActivityPage,
  aiActivityQuerySchema,
  type AiSettings,
  type AiTenantUsage,
  updateAiSettingsSchema,
} from "@/lib/schemas/ai-chat";
import { TenantRuleError } from "@/lib/tenant/errors";
import { isPersonal } from "@/lib/tools/ceiling";

/** `/api/ai/settings` e `/api/ai/usage`: gestão da organização, só de quem tem `ai_chat:manage` (owner). */
export const settingsRoutes = new Hono<TenantEnv>();

settingsRoutes.onError(handleTenantError);

const mayManage = requirePermission("ai_chat", "manage");

settingsRoutes.use("/api/ai/settings/*", ...teamGuards, jsonBodyLimit, mayManage);
settingsRoutes.use("/api/ai/usage", ...teamGuards, mayManage);
settingsRoutes.use("/api/ai/activity", ...teamGuards, mayManage);

async function view(tenantId: string, setting: AiSettingRow): Promise<AiSettings> {
  const [featureInPlan, monthlyLimit, models, { defaultModel, keyRefused }, portal] =
    await Promise.all([
      hasFeature(tenantId, AI_CHAT_FEATURE),
      monthlyMessageLimit(tenantId),
      selectableModels(tenantId),
      currentDefault(tenantId),
      portalNoticeApproved() ? currentDefault(tenantId, "portal") : null,
    ]);

  return {
    enabled: isOn(setting),
    modelChoiceEnabled: setting.modelChoiceEnabled,
    defaultModelId: setting.defaultModelId,
    instructions: setting.instructions,
    sets: AI_TOOL_SETS.filter((set) => setting.sets.includes(set)),
    personalDataEnabled: setting.personalDataEnabled,
    writeEnabled: setting.writeEnabled,
    portalEnabled: setting.portalEnabled,
    portalInstructions: setting.portalInstructions,
    portalModelId: setting.portalModelId,
    portalDailyPerCustomer: setting.portalDailyPerCustomer,
    portalMonthlyCap: setting.portalMonthlyCap,
    areas: availableSets().map((id) => ({ id, personalData: isPersonal(id) })),
    featureInPlan,
    monthlyLimit,
    terms: {
      ...ownerTerms(),
      acceptedVersion: setting.termsVersion,
      acceptedAt: setting.termsAcceptedAt?.toISOString() ?? null,
    },
    models: models.map(toOption),
    configured: defaultModel !== null,
    keyRefused,
    portal: portal && {
      models: models.filter(({ portalAllowed }) => portalAllowed).map(toOption),
      configured: portal.defaultModel !== null,
    },
  };
}

settingsRoutes.get("/api/ai/settings", async (c) => {
  const { id } = c.get("tenant");
  return c.json<AiSettings>(await view(id, await readSettings(id)));
});

const actorOf = (c: Context<TenantEnv>) => ({ actor: { id: c.get("user").id }, ip: clientKey(c) });

/** `confirmIdentity` não limita sozinha: este é o freio de quem tenta adivinhar a senha. */
const writeLimit = rateLimit({
  name: "ai-settings",
  limit: 5,
  windowMs: MINUTE,
  key: (c) => c.get("user").id,
});

settingsRoutes.put(
  "/api/ai/settings",
  blockWhileImpersonating,
  writeLimit,
  zValidator("json", updateAiSettingsSchema, validationError),
  async (c) => {
    const { identity, acceptTerms, ...changes } = c.req.valid("json");
    const { id } = c.get("tenant");
    const current = await readSettings(id);
    const turningOn = changes.enabled === true && !isOn(current);

    if (!(await hasFeature(id, AI_CHAT_FEATURE))) throw new AiError("AI_DISABLED");
    if (turningOn && acceptTerms !== TERMS_VERSION) throw termsRequired();

    const personalData = changes.personalDataEnabled ?? current.personalDataEnabled;
    if (!personalData && changes.sets?.some(isPersonal)) {
      throw new TenantRuleError(
        400,
        "AI_SETS_NEED_PERSONAL_DATA",
        "Libere os dados de clientes para marcar essas áreas.",
      );
    }
    // Religar o interruptor não traz de volta, sem ninguém ver, as áreas que ele tinha fechado.
    if (changes.personalDataEnabled === false && !changes.sets) {
      changes.sets = AI_TOOL_SETS.filter((set) => current.sets.includes(set) && !isPersonal(set));
    }

    const openingPortal = changes.portalEnabled === true && !current.portalEnabled;
    if (openingPortal && !portalNoticeApproved()) {
      throw new TenantRuleError(
        409,
        "AI_PORTAL_UNAVAILABLE",
        "O assistente do portal ainda não está disponível nesta instalação.",
      );
    }

    const openingWrites = changes.writeEnabled === true && !current.writeEnabled;
    const identified =
      turningOn ||
      openingPortal ||
      openingWrites ||
      (personalData && !current.personalDataEnabled);
    if (identified) {
      if (!identity) throw identityRequired();
      await confirmIdentity(c.get("user"), identity);
    }
    if (changes.defaultModelId) await assertSelectable(id, changes.defaultModelId);
    if (changes.portalModelId) await assertSelectable(id, changes.portalModelId, { portal: true });

    const saved = await saveSettings(id, changes, actorOf(c), {
      termsAccepted: turningOn,
      identified,
    });
    return c.json<AiSettings>(await view(id, saved));
  },
);

/** Rota própria, sem senha e sem depender do plano: fica aberta em `read_only`. */
settingsRoutes.post(
  "/api/ai/settings/disable",
  blockWhileImpersonating,
  async (c) => {
    await disableChat(c.get("tenant").id, actorOf(c));
    return c.json({ ok: true });
  },
);

settingsRoutes.get("/api/ai/usage", async (c) => {
  const { id } = c.get("tenant");
  const [used, limit, byPerson, portalUsed, { portalMonthlyCap }] = await Promise.all([
    monthlyMessagesUsed(id),
    monthlyMessageLimit(id),
    monthlyMessagesByPerson(id),
    monthlyPortalMessagesUsed(id),
    readSettings(id),
  ]);

  return c.json<AiTenantUsage>({
    period: periodOf(),
    used,
    limit,
    byPerson,
    portal: portalNoticeApproved() ? { used: portalUsed, cap: portalMonthlyCap } : null,
  });
});

settingsRoutes.get(
  "/api/ai/activity",
  zValidator("query", aiActivityQuerySchema, validationError),
  async (c) => c.json<AiActivityPage>(await listActivity(c.get("tenant").id, c.req.valid("query"))),
);
