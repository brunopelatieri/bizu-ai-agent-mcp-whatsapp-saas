import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { jsonBodyLimit, MINUTE, validationError } from "@/api/guards";
import { blockWhileImpersonating } from "@/api/impersonation";
import { requirePermission, type TenantEnv } from "@/api/permissions";
import { clientKey, rateLimit } from "@/api/rate-limit";
import { handleTenantError } from "@/api/tenant-errors";
import { currentDefault, toOption } from "@/lib/ai-chat/models";
import { teamGuards } from "@/lib/ai-chat/routes/guards";
import {
  type AiSettingRow,
  assertSelectable,
  disableChat,
  isOn,
  readSettings,
  saveSettings,
  selectableModels,
} from "@/lib/ai-chat/settings-store";
import { ownerTerms, TERMS_VERSION } from "@/lib/ai-chat/terms";
import { AiError } from "@/lib/ai/errors";
import {
  monthlyMessageLimit,
  monthlyMessagesByPerson,
  monthlyMessagesUsed,
  periodOf,
} from "@/lib/ai/usage-store";
import { AI_CHAT_FEATURE } from "@/lib/billing/constants";
import { hasFeature } from "@/lib/billing/features";
import { confirmIdentity } from "@/lib/lgpd/identity";
import {
  type AiSettings,
  type AiTenantUsage,
  updateAiSettingsSchema,
} from "@/lib/schemas/ai-chat";
import { TenantRuleError } from "@/lib/tenant/errors";

/** `/api/ai/settings` e `/api/ai/usage`: gestão da organização, só de quem tem `ai_chat:manage` (owner). */
export const settingsRoutes = new Hono<TenantEnv>();

settingsRoutes.onError(handleTenantError);

const mayManage = requirePermission("ai_chat", "manage");

settingsRoutes.use("/api/ai/settings/*", ...teamGuards, jsonBodyLimit, mayManage);
settingsRoutes.use("/api/ai/usage", ...teamGuards, mayManage);

async function view(tenantId: string, setting: AiSettingRow): Promise<AiSettings> {
  const [featureInPlan, monthlyLimit, models, defaultModel] = await Promise.all([
    hasFeature(tenantId, AI_CHAT_FEATURE),
    monthlyMessageLimit(tenantId),
    selectableModels(),
    currentDefault(tenantId),
  ]);

  return {
    enabled: isOn(setting),
    modelChoiceEnabled: setting.modelChoiceEnabled,
    defaultModelId: setting.defaultModelId,
    instructions: setting.instructions,
    featureInPlan,
    monthlyLimit,
    terms: {
      ...ownerTerms(),
      acceptedVersion: setting.termsVersion,
      acceptedAt: setting.termsAcceptedAt?.toISOString() ?? null,
    },
    models: models.map(toOption),
    configured: defaultModel !== null,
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
    if (turningOn && acceptTerms !== TERMS_VERSION) {
      throw new TenantRuleError(409, "AI_TERMS_REQUIRED", "Leia e aceite o termo para ligar.");
    }
    if (turningOn) {
      if (!identity) {
        throw new TenantRuleError(400, "IDENTITY_REQUIRED", "Informe sua senha para ligar.");
      }
      await confirmIdentity(c.get("user"), identity);
    }
    if (changes.defaultModelId) await assertSelectable(changes.defaultModelId);

    const saved = await saveSettings(id, changes, actorOf(c), { termsAccepted: turningOn });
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
  const [used, limit, byPerson] = await Promise.all([
    monthlyMessagesUsed(id),
    monthlyMessageLimit(id),
    monthlyMessagesByPerson(id),
  ]);

  return c.json<AiTenantUsage>({ period: periodOf(), used, limit, byPerson });
});
