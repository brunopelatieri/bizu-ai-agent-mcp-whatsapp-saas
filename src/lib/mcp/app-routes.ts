import { zValidator } from "@hono/zod-validator";
import { verifyOAuthQueryParams } from "@better-auth/oauth-provider";
import { and, eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import type { AuthEnv } from "@/api/auth";
import { requireAuth } from "@/api/auth";
import { authRateLimit, jsonBodyLimit, sameOrigin, validationError } from "@/api/guards";
import { blockWhileImpersonating } from "@/api/impersonation";
import { refusal } from "@/api/permissions";
import { PHONE_UNVERIFIED } from "@/api/phone-gate";
import { clientKey } from "@/api/rate-limit";
import { handleTenantError } from "@/api/tenant-errors";
import { getDb } from "@/db";
import { withTenant } from "@/db/rls";
import { mcpConnection, mcpTenantSetting, oauthClient } from "@/db/schema";
import { audit } from "@/lib/audit";
import { CLIENT_IP_HEADER } from "@/lib/auth/constants";
import { permissionsOf } from "@/lib/auth/permissions";
import { getAuth } from "@/lib/auth/server";
import { MCP_FEATURE } from "@/lib/billing/constants";
import { hasFeature } from "@/lib/billing/features";
import { withinLimit } from "@/lib/billing/limits";
import { getEnv } from "@/lib/env";
import { acceptance } from "@/lib/mcp/auth";
import {
  allowedClient,
  allowedDcrRedirect,
  appOrigin,
  clientOrigin,
  CONSENT_PAGE,
  isDocumentClient,
  issuer,
} from "@/lib/mcp/config";
import { phoneAllows } from "@/lib/mcp/connections";
import { setOptions, termsView } from "@/lib/mcp/management";
import { noStore, refusePrincipal, whenEnabled } from "@/lib/mcp/route-guards";
import { allowedSets, withinCeiling } from "@/lib/mcp/sets";
import { MCP_TERMS_VERSION } from "@/lib/mcp/terms";
import {
  type AssistantAuthorization,
  assistantAuthorizationSchema,
  type AssistantRequestView,
  assistantRequestQuerySchema,
} from "@/lib/schemas/assistants";
import { TenantRuleError } from "@/lib/tenant/errors";
import { findMembership, listMemberships } from "@/lib/tenant/membership";
import { loadRoleCatalog } from "@/lib/tenant/roles";

/** A tela de autorização: o que ela mostra (`GET`) e o que o botão grava (`POST`). */
export const appRoutes = new Hono<AuthEnv>();

/** A mesma para não membro, sem permissão, desligado e sem o recurso no plano: não diz qual. */
const notAllowed = () =>
  new TenantRuleError(
    403,
    "ASSISTANT_FORBIDDEN",
    "Você não pode conectar um assistente a esta organização.",
  );
const invalidRequest = () =>
  new TenantRuleError(
    400,
    "ASSISTANT_REQUEST_INVALID",
    "Pedido inválido ou vencido. Comece de novo pelo assistente.",
  );

/**
 * Os passos do provedor, em processo, com a sessão de quem clicou. Por fora são 404: só passam dentro de
 * `acceptance` (`src/lib/mcp/auth.ts`).
 */
async function providerStep(c: Context, step: "continue" | "consent", body: unknown) {
  const response = await getAuth().handler(
    new Request(`${issuer()}/oauth2/${step}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        Origin: appOrigin(),
        Cookie: c.req.header("Cookie") ?? "",
        [CLIENT_IP_HEADER]: clientKey(c),
      },
      body: JSON.stringify(body),
    }),
  );
  const { url } = (await response.json().catch(() => ({}))) as { url?: unknown };

  return response.ok && typeof url === "string" ? url : null;
}

type Accepted = Extract<AssistantAuthorization, { accept: true }>;

/** O aplicativo do pedido assinado, se ainda for aceito. */
async function requestedApp(query: URLSearchParams) {
  const clientId = query.get("client_id") ?? "";
  const redirect = query.get("redirect_uri") ?? "";
  const allowed = isDocumentClient(clientId)
    ? allowedClient(clientId)
    : allowedDcrRedirect(redirect);
  const origin = clientOrigin(clientId, redirect);
  const [client] = await getDb()
    .select({ name: oauthClient.name, disabled: oauthClient.disabled })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId));
  if (!allowed || !origin || !client || client.disabled) return null;

  // O nome é declarado pelo aplicativo: só para mostrar, em uma linha.
  const name = (client.name ?? "").replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 80);
  return { clientId, origin, name: name || new URL(origin).host };
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Onde a pessoa pode conectar agora, com o teto de cada lugar. Quem não passa não aparece, e o motivo
 * não é informado. O `POST` confere tudo outra vez: esta lista só monta a tela.
 */
async function connectableOrganizations(userId: string, twoFactorEnabled: boolean) {
  const organizations: AssistantRequestView["organizations"] = [];

  for (const membership of await listMemberships(userId)) {
    const { id, name, status, accessMode, role, require2fa } = membership;
    if (status !== "active" || accessMode !== "full") continue;
    if (require2fa && !twoFactorEnabled) continue;
    if (!permissionsOf(await loadRoleCatalog(id), role).includes("assistant:connect")) continue;

    const [setting] = await withTenant(id, (tx) =>
      tx.select().from(mcpTenantSetting).where(eq(mcpTenantSetting.tenantId, id)),
    );
    if (!setting?.enabled || !(await hasFeature(id, MCP_FEATURE))) continue;
    if (!(await phoneAllows(userId, id))) continue;

    organizations.push({
      id,
      name,
      ceiling: {
        write: setting.writeEnabled,
        delete: setting.deleteEnabled,
        sets: allowedSets(setting),
      },
    });
  }

  return organizations;
}

/** Confere tudo de novo na organização **escolhida**, que pode não ser a aberta na sessão. */
async function assertCanConnect(c: Context<AuthEnv>, choice: Accepted) {
  const user = c.get("user");
  const membership = await findMembership(user.id, choice.tenantId);
  if (!membership) throw notAllowed();

  const permissions = permissionsOf(await loadRoleCatalog(membership.id), membership.role);
  if (!permissions.includes("assistant:connect")) throw notAllowed();

  const refused = refusal(c, membership);
  if (refused) return refused;
  // `requireAuth` conferiu o telefone na organização aberta, que pode não ser a escolhida.
  if (!(await phoneAllows(user.id, choice.tenantId))) return c.json(PHONE_UNVERIFIED, 403);
  if (membership.require2fa && !user.twoFactorEnabled) {
    throw new TenantRuleError(
      403,
      "TENANT_2FA_REQUIRED",
      "Esta organização exige verificação em duas etapas.",
    );
  }

  const [setting] = await withTenant(choice.tenantId, (tx) =>
    tx.select().from(mcpTenantSetting).where(eq(mcpTenantSetting.tenantId, choice.tenantId)),
  );
  if (!setting?.enabled || !(await hasFeature(choice.tenantId, MCP_FEATURE))) throw notAllowed();

  if (!withinCeiling(choice, setting)) {
    throw new TenantRuleError(
      403,
      "ASSISTANT_ABOVE_CEILING",
      "A organização não libera tudo o que você marcou.",
    );
  }
  return null;
}

/** `pending`: só vale quando o aplicativo trocar o código. */
async function createPending(
  userId: string,
  choice: Accepted,
  app: { clientId: string; origin: string; name: string },
) {
  const { tenantId, writeEnabled, deleteEnabled, sets, termsVersion } = choice;
  const { clientId } = app;

  return withinLimit(
    tenantId,
    "mcp_connections",
    { ignoreMcpConnection: { userId, clientId } },
    async (tx) => {
      const [row] = await tx
        .insert(mcpConnection)
        .values({
          tenantId,
          userId,
          clientId,
          appName: app.name,
          appOrigin: app.origin,
          writeEnabled,
          deleteEnabled,
          sets,
          termsVersion,
          termsAcceptedAt: new Date(),
        })
        .returning({ id: mcpConnection.id });
      if (!row) throw new Error("Conexão não gravada.");
      return row.id;
    },
  );
}

/** O código sai daqui: `continue` devolve a consulta **nova**, e é ela que o `consent` aceita. */
async function grant(c: Context, request: string) {
  const next = await providerStep(c, "continue", { postLogin: true, oauth_query: request });
  if (!next?.replace(appOrigin(), "").startsWith(`${CONSENT_PAGE}?`)) return null;

  const url = await providerStep(c, "consent", {
    accept: true,
    oauth_query: next.slice(next.indexOf("?") + 1),
  });
  return url && URL.canParse(url) && new URL(url).searchParams.has("code") ? url : null;
}

// Só lê: o pedido assinado não é consumido aqui. Sem `requireTenant`, porque a pessoa ainda está
// escolhendo a organização. A sessão personificada não vê a lista de organizações de ninguém.
appRoutes.get(
  "/api/me/assistants/authorization",
  whenEnabled,
  noStore,
  refusePrincipal,
  authRateLimit,
  requireAuth,
  blockWhileImpersonating,
  zValidator("query", assistantRequestQuerySchema, validationError),
  async (c) => {
    const { request } = c.req.valid("query");
    if (!(await verifyOAuthQueryParams(request, getEnv().BETTER_AUTH_SECRET))) throw invalidRequest();

    const query = new URLSearchParams(request);
    const app = await requestedApp(query);
    const redirect = query.get("redirect_uri") ?? "";
    if (!app || !URL.canParse(redirect)) throw invalidRequest();

    const { hostname, host } = new URL(redirect);
    const selfRegistered = !isDocumentClient(app.clientId);
    const { id, twoFactorEnabled } = c.get("user");
    const view: AssistantRequestView = {
      app: {
        name: app.name,
        documentHost: selfRegistered ? null : new URL(app.clientId).host,
        returnHost: host,
        loopback: LOOPBACK.has(hostname),
        selfRegistered,
      },
      organizations: await connectableOrganizations(id, twoFactorEnabled),
      sets: setOptions(),
      terms: termsView(),
    };
    return c.json(view);
  },
);

appRoutes.post(
  "/api/me/assistants/authorization",
  whenEnabled,
  authRateLimit,
  requireAuth,
  jsonBodyLimit,
  sameOrigin,
  blockWhileImpersonating,
  zValidator("json", assistantAuthorizationSchema, validationError),
  async (c) => {
    c.header("Cache-Control", "no-store");
    const choice = c.req.valid("json");
    const { request } = choice;
    if (!(await verifyOAuthQueryParams(request, getEnv().BETTER_AUTH_SECRET))) throw invalidRequest();

    if (!choice.accept) {
      const url = await acceptance.run({}, () =>
        providerStep(c, "consent", { accept: false, oauth_query: request }),
      );
      if (!url) throw invalidRequest();
      return c.json({ url });
    }

    if (choice.termsVersion !== MCP_TERMS_VERSION) {
      throw new TenantRuleError(409, "TERMS_OUTDATED", "O termo mudou. Leia e aceite de novo.");
    }
    const app = await requestedApp(new URLSearchParams(request));
    if (!app) throw invalidRequest();

    const refused = await assertCanConnect(c, choice);
    if (refused) return refused;

    const { id: userId } = c.get("user");
    const { tenantId } = choice;
    const connectionId = await createPending(userId, choice, app);

    let url: string | null = null;
    try {
      url = await acceptance.run({ connectionId }, () => grant(c, request));
    } finally {
      // Sem código, a autorização não aconteceu: não ocupa vaga do plano.
      if (!url) {
        await withTenant(tenantId, (tx) =>
          tx
            .delete(mcpConnection)
            .where(and(eq(mcpConnection.id, connectionId), eq(mcpConnection.status, "pending"))),
        );
      }
    }
    if (!url) throw invalidRequest();

    await audit("mcp.connection_authorized", {
      actor: { type: "user", id: userId },
      tenantId,
      target: { type: "mcp_connection", id: connectionId },
      metadata: {
        write: choice.writeEnabled,
        delete: choice.deleteEnabled,
        sets: choice.sets.join(","),
      },
      ip: clientKey(c),
    });
    return c.json({ url });
  },
);

appRoutes.onError(handleTenantError);
