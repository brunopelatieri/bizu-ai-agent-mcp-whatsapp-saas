import { getSessionCookie } from "better-auth/cookies";
import { eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { logError } from "@/api/log";
import { refusal } from "@/api/permissions";
import {
  PHONE_UNVERIFIED,
  phoneVerificationRequired,
  portalPhonePendingAllowed,
} from "@/api/phone-gate";
import { getDb } from "@/db";
import { portalUser as portalUserTable } from "@/db/schema";
import { PORTAL_COOKIE_PREFIX } from "@/lib/auth/constants";
import { getPortalAuth } from "@/lib/auth/portal";
import { ASSISTANT_NOT_ALLOWED, currentPrincipal, type ToolPrincipal } from "@/lib/auth/principal";
import { portalAccessBarred } from "@/lib/lgpd/deletion";
import { portalPhoneGatePasses } from "@/lib/phone/gate";
import { findPortalCustomer, type PortalCustomer } from "@/lib/portal/access";
import { isPortalRead } from "@/lib/tools/routes";

export type PortalUserContext = {
  id: string;
  email: string;
  name: string;
  emailVerified: boolean;
  phone: string | null;
  phoneNormalized: string | null;
};

export type PortalSessionContext = {
  id: string;
  createdAt: Date;
  expiresAt: Date;
  activeTenantId: string | null;
};

export type PortalAuthEnv = {
  Variables: {
    portalUser: PortalUserContext;
    portalSession: PortalSessionContext;
  };
};

export type PortalTenantEnv = {
  Variables: PortalAuthEnv["Variables"] & { customer: PortalCustomer };
};

export type ResolvedPortalSession = {
  user: PortalUserContext;
  session: PortalSessionContext;
};

/** A plataforma agendou a exclusão desta pessoa (`portalAccessBarred`). */
export type PortalBarrier = (portalUserId: string) => Promise<boolean>;

export type ResolvePortalSession = (
  headers: Headers,
) => Promise<ResolvedPortalSession | null>;

/** Lê a sessão no banco: revogada ou com o tenant trocado, vale na hora. */
const resolvePortalSession: ResolvePortalSession = async (headers) => {
  const result = await getPortalAuth().api.getSession({
    headers,
    query: { disableCookieCache: true },
  });

  if (!result) return null;

  const { user, session } = result;

  return {
    user: {
      id: user.id,
      email: user.email,
      name: user.name,
      emailVerified: user.emailVerified,
      phone: user.phone ?? null,
      phoneNormalized: user.phoneNormalized ?? null,
    },
    session: {
      id: session.id,
      createdAt: session.createdAt,
      expiresAt: session.expiresAt,
      activeTenantId: session.activeTenantId ?? null,
    },
  };
};

/**
 * O cliente em nome de quem o assistente do portal age, lido no banco a cada chamada. A organização é a
 * do principal, nunca a que a pessoa abriu depois em outra aba. `null`: a conta não existe mais.
 */
export async function resolvePortalPrincipal({
  via,
  viaId,
  portal,
  tenantId,
}: ToolPrincipal): Promise<ResolvedPortalSession | null> {
  if (!portal || !tenantId) return null;

  const [user] = await getDb()
    .select({
      id: portalUserTable.id,
      email: portalUserTable.email,
      name: portalUserTable.name,
      emailVerified: portalUserTable.emailVerified,
      phone: portalUserTable.phone,
      phoneNormalized: portalUserTable.phoneNormalized,
    })
    .from(portalUserTable)
    .where(eq(portalUserTable.id, portal.portalUserId));
  if (!user) return null;

  const now = Date.now();
  return {
    user,
    session: {
      id: `${via}:${viaId}`,
      createdAt: new Date(now),
      // Não há sessão a vencer: vale por esta chamada.
      expiresAt: new Date(now + 60_000),
      activeTenantId: tenantId,
    },
  };
}

/** Quem age no portal por um assistente: só o principal de portal, do chat, em uma leitura da lista. */
const portalPrincipalPasses = (
  { scope, via }: ToolPrincipal,
  { method, path }: { method: string; path: string },
) => scope === "portal" && via === "assistant" && isPortalRead(method, path);

/**
 * A ficha de cliente da organização em uso vale para esta sessão? Só é chamado com
 * `PHONE_VERIFICATION_REQUIRED=true` e fora da lista do que passa (`src/api/phone-gate.ts`).
 */
export type PortalPhoneGate = (
  user: PortalUserContext,
  session: PortalSessionContext,
) => Promise<boolean>;

export const defaultPortalPhoneGate: PortalPhoneGate = async (user, session) =>
  !phoneVerificationRequired() || portalPhoneGatePasses(user.id, session.activeTenantId);

/**
 * `requireAuth` do portal. Olha só o cookie `bizu_portal`, assinado com outro segredo:
 * um nunca vale pelo outro. Falha fechada: Auth indisponível não abre a rota. Na carência de
 * uma exclusão pedida pela plataforma (`barred`), a sessão vale como inexistente (401).
 *
 * Ordem das recusas, como na equipe: 401, 503, 401, 403 `EMAIL_NOT_VERIFIED` e, com
 * `PHONE_VERIFICATION_REQUIRED`, 403 `PHONE_UNVERIFIED` quando a ficha de cliente da organização em
 * uso não está confirmada (`portalPhoneGatePasses`).
 *
 * Com um principal (`runAs`, só em processo), muda só de onde vem a sessão, e o cookie nem é olhado: as
 * barreiras são as mesmas. O que não é de portal, e o que não é leitura de `PORTAL_READABLE`, para aqui.
 */
export function createRequirePortalAuth(
  resolve: ResolvePortalSession,
  barred: PortalBarrier = async () => false,
  phoneGate: PortalPhoneGate = defaultPortalPhoneGate,
) {
  return createMiddleware<PortalAuthEnv>(async (c, next) => {
    const { headers } = c.req.raw;
    const principal = currentPrincipal();

    if (principal && !portalPrincipalPasses(principal, c.req)) {
      return c.json(ASSISTANT_NOT_ALLOWED, 403);
    }

    if (!principal && !getSessionCookie(headers, { cookiePrefix: PORTAL_COOKIE_PREFIX })) {
      return c.json({ error: "Autenticação necessária." }, 401);
    }

    let resolved: ResolvedPortalSession | null;

    try {
      resolved = principal ? await resolvePortalPrincipal(principal) : await resolve(headers);
      if (resolved && (await barred(resolved.user.id))) resolved = null;
    } catch (error) {
      logError("Falha ao validar sessão do portal", error);
      return c.json({ error: "Autenticação indisponível." }, 503);
    }

    if (!resolved) {
      return c.json({ error: "Sessão inválida ou expirada." }, 401);
    }

    if (!resolved.user.emailVerified) {
      return c.json(
        { error: "Confirme seu e-mail para entrar.", code: "EMAIL_NOT_VERIFIED" },
        403,
      );
    }

    if (!portalPhonePendingAllowed(c)) {
      let passes: boolean;

      try {
        passes = await phoneGate(resolved.user, resolved.session);
      } catch (error) {
        logError("Falha ao conferir o telefone do cliente", error);
        return c.json({ error: "Autenticação indisponível." }, 503);
      }

      if (!passes) return c.json(PHONE_UNVERIFIED, 403);
    }

    c.set("portalUser", resolved.user);
    c.set("portalSession", resolved.session);
    await next();
  });
}

export const requirePortalAuth = createRequirePortalAuth(
  resolvePortalSession,
  portalAccessBarred,
  defaultPortalPhoneGate,
);

/**
 * Vem depois de `requirePortalAuth`. O tenant é o da sessão, nunca o da requisição, e o
 * vínculo é lido a cada chamada dentro de `withTenant`: cliente bloqueado cai na hora. Com um principal,
 * a ficha encontrada tem de ser a da conversa: refeita ou religada a outra conta, é 401.
 */
export const requirePortalTenant = createMiddleware<PortalTenantEnv>(
  async (c, next) => {
    const tenantId = c.get("portalSession").activeTenantId;
    let current: PortalCustomer | null = null;

    try {
      if (tenantId) {
        current = await findPortalCustomer(c.get("portalUser").id, tenantId);
      }
    } catch (error) {
      logError("Falha ao carregar o cliente do portal", error);
      return c.json({ error: "Portal indisponível." }, 503);
    }

    const principal = currentPrincipal();
    if (principal && (!current || current.id !== principal.portal?.customerId)) {
      return c.json({ error: "Sessão inválida ou expirada." }, 401);
    }

    if (current?.status !== "active") {
      return c.json(
        { error: "Escolha uma organização.", code: "PORTAL_TENANT_REQUIRED" },
        403,
      );
    }

    const refused = refusal(c, {
      status: current.tenantStatus,
      accessMode: current.accessMode,
    });
    if (refused) return refused;

    c.set("customer", current);
    await next();
  },
);
