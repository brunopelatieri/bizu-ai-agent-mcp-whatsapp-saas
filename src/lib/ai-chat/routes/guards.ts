import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import { requireAuth } from "@/api/auth";
import { authRateLimit, sameOrigin } from "@/api/guards";
import { requireTenant, type TenantEnv } from "@/api/permissions";
import { type AiSettingRow, assertChatOn } from "@/lib/ai-chat/settings-store";
import type { ThreadOwner } from "@/lib/ai-chat/thread-store";
import { getEnv } from "@/lib/env";

export type ChatEnv = TenantEnv & {
  Variables: TenantEnv["Variables"] & { aiSetting: AiSettingRow };
};

/** Módulo desligado: 404 antes de qualquer outra resposta, sem revelar o recurso. */
export const moduleEnabled = createMiddleware(async (c, next) => {
  if (!getEnv().AI_CHAT_ENABLED) return c.json({ error: "Não encontrado." }, 404);
  c.header("Cache-Control", "no-store");
  await next();
});

/** O começo de toda rota de `/api/ai/*`. O limite do corpo é de cada rota, e a permissão também. */
export const teamGuards = [
  moduleEnabled,
  sameOrigin,
  authRateLimit,
  requireAuth,
  requireTenant,
] as const;

/** Vem depois da permissão: feature no plano, chat ligado e termo vigente aceito. Falha fechada. */
export const requireChatOn = createMiddleware<ChatEnv>(async (c, next) => {
  c.set("aiSetting", await assertChatOn(c.get("tenant").id));
  await next();
});

/** De quem são as conversas desta requisição: sempre da sessão. */
export const ownerOf = (c: Context<ChatEnv>): ThreadOwner => ({
  tenantId: c.get("tenant").id,
  userId: c.get("user").id,
});
