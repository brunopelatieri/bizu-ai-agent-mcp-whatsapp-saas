import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { every } from "hono/combine";
import { requireAuth, requirePlatform } from "@/api/auth";
import {
  authRateLimit,
  jsonBodyLimit,
  MINUTE,
  sameOrigin,
  validationError,
  validId,
} from "@/api/guards";
import { blockMutationsWhileImpersonating, blockWhileImpersonating } from "@/api/impersonation";
import { requirePermission, requireTenant, type TenantEnv } from "@/api/permissions";
import { clientKey, rateLimit } from "@/api/rate-limit";
import { handleTenantError } from "@/api/tenant-errors";
import { confirmIdentity } from "@/lib/lgpd/identity";
import {
  listMyConnections,
  listTeamConnections,
  readAdminView,
  readSettingsView,
  revokeAsPlatform,
  revokeOwnConnection,
  revokeTeamConnection,
  updateSettings,
} from "@/lib/mcp/management";
import { readPlatformView, updatePlatformSetting } from "@/lib/mcp/platform";
import { noStore, refusePrincipal, whenEnabled } from "@/lib/mcp/route-guards";
import {
  adminAssistantsQuerySchema,
  assistantConnectionsQuerySchema,
  assistantSettingsSchema,
  platformAssistantsSchema,
} from "@/lib/schemas/assistants";

/**
 * Gestão das conexões. Três alcances: as próprias (`/api/me/assistants/*`), as da organização
 * (`/api/assistants/*`, `assistant:manage`) e a plataforma (`/api/admin/assistants*`). Quem personifica
 * lê, mas não muda nem revoga; assistente nenhum alcança nada daqui.
 */
export const managementRoutes = new Hono<TenantEnv>();

managementRoutes.onError(handleTenantError);

const actorOf = (c: Context<TenantEnv>) => ({ userId: c.get("user").id, ip: clientKey(c) });

/** O que toda rota daqui faz antes de olhar a sessão. */
const guard = every(whenEnabled, noStore, refusePrincipal, sameOrigin, authRateLimit);
const canConnect = requirePermission("assistant", "connect");
const canManage = requirePermission("assistant", "manage");

managementRoutes.get(
  "/api/me/assistants/connections",
  guard,
  requireAuth,
  requireTenant,
  canConnect,
  blockMutationsWhileImpersonating,
  async (c) => c.json(await listMyConnections(c.get("user").id, c.get("tenant").id)),
);

managementRoutes.delete(
  "/api/me/assistants/connections/:id",
  guard,
  requireAuth,
  requireTenant,
  canConnect,
  blockMutationsWhileImpersonating,
  validId,
  async (c) => {
    await revokeOwnConnection(c.get("tenant").id, c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  },
);

managementRoutes.get(
  "/api/assistants/settings",
  guard,
  requireAuth,
  requireTenant,
  canManage,
  blockMutationsWhileImpersonating,
  async (c) => c.json(await readSettingsView(c.get("tenant").id)),
);

/** Ligar e liberar pedem a senha: é também o freio de quem tenta adivinhá-la com a sessão aberta. */
const settingsLimit = rateLimit({
  name: "assistant-settings",
  limit: 10,
  windowMs: MINUTE,
  key: (c) => c.get("user").id,
});

managementRoutes.put(
  "/api/assistants/settings",
  guard,
  requireAuth,
  requireTenant,
  canManage,
  blockMutationsWhileImpersonating,
  settingsLimit,
  jsonBodyLimit,
  zValidator("json", assistantSettingsSchema, validationError),
  async (c) =>
    c.json(
      await updateSettings(c.get("tenant").id, c.req.valid("json"), actorOf(c), (identity) =>
        confirmIdentity(c.get("user"), identity),
      ),
    ),
);

managementRoutes.get(
  "/api/assistants/connections",
  guard,
  requireAuth,
  requireTenant,
  canManage,
  blockMutationsWhileImpersonating,
  zValidator("query", assistantConnectionsQuerySchema, validationError),
  async (c) => c.json(await listTeamConnections(c.get("tenant").id, c.req.valid("query").page)),
);

managementRoutes.delete(
  "/api/assistants/connections/:id",
  guard,
  requireAuth,
  requireTenant,
  canManage,
  blockMutationsWhileImpersonating,
  validId,
  async (c) => {
    await revokeTeamConnection(c.get("tenant").id, c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  },
);

managementRoutes.get(
  "/api/admin/assistants",
  guard,
  requireAuth,
  requirePlatform(),
  zValidator("query", adminAssistantsQuerySchema, validationError),
  async (c) => {
    const { page, q } = c.req.valid("query");
    const user = c.get("user");
    const platform = user.platformRole === "platform_owner" ? await readPlatformView(user) : null;
    return c.json({ ...(await readAdminView(page, q)), platform });
  },
);

/** Liga (com a senha e o termo) ou desliga a conexão da plataforma. Desligar revoga todas. */
managementRoutes.put(
  "/api/admin/assistants/platform",
  guard,
  requireAuth,
  requirePlatform(["platform_owner"]),
  blockWhileImpersonating,
  settingsLimit,
  jsonBodyLimit,
  zValidator("json", platformAssistantsSchema, validationError),
  async (c) => {
    const user = c.get("user");
    await updatePlatformSetting(c.req.valid("json"), actorOf(c), (identity) =>
      confirmIdentity(user, identity),
    );
    return c.json(await readPlatformView(user));
  },
);

// Só o proprietário: no `/admin`, o suporte lê (`docs/context/tech/22-admin.md`).
managementRoutes.delete(
  "/api/admin/assistants/connections/:id",
  guard,
  requireAuth,
  requirePlatform(["platform_owner"]),
  blockWhileImpersonating,
  validId,
  async (c) => {
    await revokeAsPlatform(c.req.valid("param").id, actorOf(c));
    return c.body(null, 204);
  },
);
