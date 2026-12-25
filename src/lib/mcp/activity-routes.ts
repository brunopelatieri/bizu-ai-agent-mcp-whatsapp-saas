import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { requireAuth } from "@/api/auth";
import { authRateLimit, validationError } from "@/api/guards";
import { requirePermission, requireTenant, type TenantEnv } from "@/api/permissions";
import { handleTenantError } from "@/api/tenant-errors";
import { listAssistantActivity } from "@/lib/mcp/activity";
import { whenEnabled } from "@/lib/mcp/route-guards";
import { assistantActivityQuerySchema } from "@/lib/schemas/assistants";

/** "Atividade dos assistentes": o que as conexões da organização chamaram, sem conteúdo. */
export const activityRoutes = new Hono<TenantEnv>();

activityRoutes.get(
  "/api/assistants/activity",
  whenEnabled,
  authRateLimit,
  requireAuth,
  requireTenant,
  requirePermission("assistant", "manage"),
  zValidator("query", assistantActivityQuerySchema, validationError),
  async (c) => c.json(await listAssistantActivity(c.get("tenant").id, c.req.valid("query"))),
);

activityRoutes.onError(handleTenantError);
