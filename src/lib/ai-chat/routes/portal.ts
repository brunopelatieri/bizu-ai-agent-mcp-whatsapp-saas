import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import {
  authRateLimit,
  jsonBodyLimit,
  jsonBodyLimitOf,
  sameOrigin,
  validationError,
} from "@/api/guards";
import { type PortalTenantEnv, requirePortalAuth, requirePortalTenant } from "@/api/portal-auth";
import { handleTenantError } from "@/api/tenant-errors";
import { withTenant } from "@/db/rls";
import { CHAT_BODY_MAX_BYTES } from "@/lib/ai-chat/limits";
import { currentDefault } from "@/lib/ai-chat/models";
import { portalError, portalErrorCode } from "@/lib/ai-chat/portal/errors";
import { runPortalTurn } from "@/lib/ai-chat/portal/turn";
import {
  assertMessageLength,
  messageRateLimit,
  mountConversation,
  requireNotice,
} from "@/lib/ai-chat/routes/conversation";
import { moduleEnabled } from "@/lib/ai-chat/routes/guards";
import { type AiSettingRow, noticeAccepted, portalSetting } from "@/lib/ai-chat/settings-store";
import { portalNotice } from "@/lib/ai-chat/terms";
import type { PortalOwner } from "@/lib/ai-chat/thread-store";
import { customerMessagesToday } from "@/lib/ai/usage-store";
import { getEnv } from "@/lib/env";
import { type AiChatConfig, portalChatRequestSchema } from "@/lib/schemas/ai-chat";

/**
 * O assistente do cliente em `/api/portal/ai/*` (AC8). Montado antes de `portalRoutes`, cujo limite de
 * corpo é menor que o de uma mensagem. A equipe não lê estas conversas, e elas não abrem em `/api/ai/*`.
 * Não há anexo, troca de modelo, agente nem contexto de tela: o que não é da lista é 400.
 */
type PortalChatEnv = {
  Variables: PortalTenantEnv["Variables"] & { aiSetting: AiSettingRow };
};

export const portalChatRoutes = new Hono<PortalChatEnv>();

portalChatRoutes.onError((error, c) => handleTenantError(portalError(error), c));

/** Desligado, fora do plano ou com termo antigo: para o cliente, o recurso não existe. */
const requirePortalChat = createMiddleware<PortalChatEnv>(async (c, next) => {
  const setting = await portalSetting(c.get("customer").tenant.id);
  if (!setting) return c.json({ error: "Não encontrado." }, 404);

  c.set("aiSetting", setting);
  await next();
});

for (const [path, limit] of [
  ["/api/portal/ai/config", jsonBodyLimit],
  ["/api/portal/ai/notice", jsonBodyLimit],
  ["/api/portal/ai/threads/*", jsonBodyLimit],
  ["/api/portal/ai/chat", jsonBodyLimitOf(CHAT_BODY_MAX_BYTES)],
] as const) {
  portalChatRoutes.use(
    path,
    moduleEnabled,
    sameOrigin,
    limit,
    authRateLimit,
    requirePortalAuth,
    requirePortalTenant,
    requirePortalChat,
  );
}

/** De quem são as conversas: a conta e a ficha da sessão, na organização em uso. */
const ownerOf = (c: Context<PortalChatEnv>): PortalOwner => {
  const { id, tenant } = c.get("customer");
  return { tenantId: tenant.id, portalUserId: c.get("portalUser").id, customerId: id };
};

portalChatRoutes.get("/api/portal/ai/config", async (c) => {
  const owner = ownerOf(c);
  const { tenant, accessMode } = c.get("customer");
  const [accepted, { defaultModel }, used] = await Promise.all([
    noticeAccepted(owner),
    currentDefault(tenant.id, "portal"),
    withTenant(tenant.id, (tx) => customerMessagesToday(tx, owner.customerId)),
  ]);

  return c.json<AiChatConfig>({
    notice: { ...portalNotice(tenant.name), accepted },
    models: [],
    // De quem é a chave, e se ela foi recusada, não é assunto do cliente.
    defaultModel: defaultModel && { ...defaultModel, ownKey: false },
    keyRefused: false,
    modelChoiceEnabled: false,
    areas: [],
    usage: { used, limit: c.get("aiSetting").portalDailyPerCustomer },
    maxInputChars: getEnv().AI_MAX_INPUT_CHARS,
    readOnly: accessMode === "read_only",
    canManage: false,
  });
});

mountConversation(portalChatRoutes, {
  base: "/api/portal/ai",
  ownerOf,
  showsSources: () => false,
  shownCode: portalErrorCode,
});

portalChatRoutes.post(
  "/api/portal/ai/chat",
  requireNotice(ownerOf),
  messageRateLimit("ai-chat-portal", (c) => c.get("portalUser").id),
  zValidator("json", portalChatRequestSchema, validationError),
  async (c) => {
    const request = c.req.valid("json");
    assertMessageLength(request.message.text);

    return runPortalTurn({
      owner: ownerOf(c),
      sessionId: c.get("portalSession").id,
      tenantName: c.get("customer").tenant.name,
      setting: c.get("aiSetting"),
      request,
    });
  },
);
