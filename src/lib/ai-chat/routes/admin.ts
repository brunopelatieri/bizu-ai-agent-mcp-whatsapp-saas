import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { type AuthEnv, requireAuth, requirePlatform } from "@/api/auth";
import {
  authRateLimit,
  jsonBodyLimit,
  jsonBodyLimitOf,
  MINUTE,
  sameOrigin,
  validationError,
} from "@/api/guards";
import { blockWhileImpersonating } from "@/api/impersonation";
import { clientKey, rateLimit } from "@/api/rate-limit";
import { handleTenantError } from "@/api/tenant-errors";
import { CHAT_BODY_MAX_BYTES } from "@/lib/ai-chat/limits";
import { currentDefault, toOption } from "@/lib/ai-chat/models";
import {
  adminChatIsOn,
  assertAdminChatOn,
  mayUseAdminChat,
  readAdminChat,
  updateAdminChat,
} from "@/lib/ai-chat/platform/setting-store";
import { runAdminTurn } from "@/lib/ai-chat/platform/turn";
import {
  assertMessageLength,
  messageRateLimit,
  mountConversation,
  requireNotice,
} from "@/lib/ai-chat/routes/conversation";
import { moduleEnabled } from "@/lib/ai-chat/routes/guards";
import { assertSelectable, noticeAccepted, selectableModels } from "@/lib/ai-chat/settings-store";
import { platformNotice, platformTerms } from "@/lib/ai-chat/terms";
import type { ThreadOwner } from "@/lib/ai-chat/thread-store";
import { getEnv } from "@/lib/env";
import { confirmIdentity } from "@/lib/lgpd/identity";
import {
  type AdminChatSettings,
  adminChatRequestSchema,
  type AiChatConfig,
  updateAdminChatSchema,
} from "@/lib/schemas/ai-chat";

/**
 * O assistente da administração em `/api/admin/ai/*` (AC6). Montado antes de `adminAiRoutes`, com a
 * própria cadeia de guardas. Só o proprietário; conversar pede também o 2FA e o interruptor ligado. Não
 * há anexo, agente nem contexto de tela: o que não é da lista é 400.
 */
export const adminChatRoutes = new Hono<AuthEnv>();

adminChatRoutes.onError(handleTenantError);

/** O que muda em relação à equipe: não há organização nem plano a conferir. */
const ownerGuards = [
  authRateLimit,
  requireAuth,
  requirePlatform(["platform_owner"]),
  blockWhileImpersonating,
] as const;

const needs2fa = {
  error: "Ative a verificação em duas etapas para usar o assistente da administração.",
  code: "PLATFORM_2FA_REQUIRED",
};

/** O 2FA vale com qualquer `NODE_ENV`: `requirePlatform` só o cobra em produção. */
const requireAdminChat = createMiddleware<AuthEnv>(async (c, next) => {
  if (!mayUseAdminChat(c.get("user"))) return c.json(needs2fa, 403);
  await assertAdminChatOn();
  await next();
});

adminChatRoutes.use(
  "/api/admin/ai/settings",
  moduleEnabled,
  sameOrigin,
  jsonBodyLimit,
  ...ownerGuards,
);
for (const [path, limit] of [
  ["/api/admin/ai/config", jsonBodyLimit],
  ["/api/admin/ai/notice", jsonBodyLimit],
  ["/api/admin/ai/threads/*", jsonBodyLimit],
  ["/api/admin/ai/chat", jsonBodyLimitOf(CHAT_BODY_MAX_BYTES)],
] as const) {
  adminChatRoutes.use(path, moduleEnabled, sameOrigin, limit, ...ownerGuards, requireAdminChat);
}

/** De quem são as conversas: sempre da sessão, e nunca de uma organização. */
const ownerOf = (c: Context<AuthEnv>): ThreadOwner => ({ tenantId: null, userId: c.get("user").id });

// --- Interruptor e termo ------------------------------------------------------------------------

async function settingsView(c: Context<AuthEnv>): Promise<AdminChatSettings> {
  const [setting, { defaultModel }] = await Promise.all([readAdminChat(), currentDefault(null)]);

  return {
    enabled: adminChatIsOn(setting),
    twoFactorEnabled: c.get("user").twoFactorEnabled,
    configured: defaultModel !== null,
    terms: {
      ...platformTerms(),
      acceptedVersion: setting.termsVersion,
      acceptedAt: setting.acceptedAt,
    },
  };
}

adminChatRoutes.get("/api/admin/ai/settings", async (c) =>
  c.json<AdminChatSettings>(await settingsView(c)),
);

/** O freio de quem tenta adivinhar a senha. Só ao ligar: desligar nunca espera. */
const enableLimit = rateLimit({
  name: "admin-ai-chat",
  limit: 5,
  windowMs: MINUTE,
  key: (c) => c.get("user").id,
});

adminChatRoutes.put(
  "/api/admin/ai/settings",
  zValidator("json", updateAdminChatSchema, validationError),
  async (c, next) => {
    if (!c.req.valid("json").enabled) return next();
    if (!mayUseAdminChat(c.get("user"))) return c.json(needs2fa, 403);
    return enableLimit(c, next);
  },
  async (c) => {
    const person = c.get("user");
    await updateAdminChat(c.req.valid("json"), { id: person.id, ip: clientKey(c) }, (identity) =>
      confirmIdentity(person, identity),
    );

    return c.json<AdminChatSettings>(await settingsView(c));
  },
);

// --- Conversa -----------------------------------------------------------------------------------

adminChatRoutes.get("/api/admin/ai/config", async (c) => {
  const [accepted, models, { defaultModel }] = await Promise.all([
    noticeAccepted(ownerOf(c)),
    selectableModels(null),
    currentDefault(null),
  ]);

  return c.json<AiChatConfig>({
    notice: { ...platformNotice(), accepted },
    models: models.map(toOption),
    defaultModel,
    keyRefused: false,
    modelChoiceEnabled: true,
    areas: [],
    usage: null,
    maxInputChars: getEnv().AI_MAX_INPUT_CHARS,
    readOnly: false,
    canManage: true,
  });
});

mountConversation(adminChatRoutes, {
  base: "/api/admin/ai",
  ownerOf,
  showsSources: () => false,
  assertModel: (_c, modelId) => assertSelectable(null, modelId),
});

adminChatRoutes.post(
  "/api/admin/ai/chat",
  requireNotice(ownerOf),
  messageRateLimit,
  zValidator("json", adminChatRequestSchema, validationError),
  async (c) => {
    const request = c.req.valid("json");
    assertMessageLength(request.message?.text);

    return runAdminTurn({ userId: c.get("user").id, sessionId: c.get("session").id }, request);
  },
);
