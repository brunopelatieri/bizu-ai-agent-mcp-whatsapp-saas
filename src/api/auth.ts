import { getSessionCookie } from "better-auth/cookies";
import { eq } from "drizzle-orm";
import { createMiddleware } from "hono/factory";
import { logError } from "@/api/log";
import { getDb } from "@/db";
import { user as userTable } from "@/db/schema";
import { withImpersonator } from "@/lib/audit";
import { AUTH_COOKIE_PREFIX } from "@/lib/auth/constants";
import {
  ASSISTANT_NOT_ALLOWED,
  currentPrincipal,
  type ToolPrincipal,
} from "@/lib/auth/principal";
import { getAuth } from "@/lib/auth/server";
import { impersonationExpired } from "@/lib/auth/sessions";
import { getEnv } from "@/lib/env";
import { teamPhoneGatePasses } from "@/lib/phone/gate";
import {
  PHONE_UNVERIFIED,
  phoneVerificationRequired,
  teamPhonePendingAllowed,
} from "@/api/phone-gate";
import { type AuthUser, type PlatformRole, toAuthUser } from "@/lib/auth/types";
import { isPlatformRead } from "@/lib/tools/routes";

export type AuthSession = { id: string; expiresAt: Date };

export type AuthEnv = {
  Variables: {
    user: AuthUser;
    session: AuthSession;
    activeOrganizationId: string | null;
  };
};

export type ResolvedSession = {
  user: AuthUser;
  session: AuthSession;
  activeOrganizationId?: string | null;
};

/** Retorna a sessão dos cookies, `null` se não houver e lança se o Auth falhar. */
export type ResolveSession = (headers: Headers) => Promise<ResolvedSession | null>;

/**
 * Lê a sessão no banco, sem o cache do cookie: a sessão revogada cai na hora, não
 * em até 5 minutos.
 */
export const resolveSession: ResolveSession = async (headers) => {
  const result = await getAuth().api.getSession({
    headers,
    query: { disableCookieCache: true },
  });

  if (!result) return null;

  if (
    result.session.impersonatedBy &&
    (await impersonationExpired(result.session.id))
  ) {
    return null;
  }

  return {
    user: toAuthUser(result),
    session: { id: result.session.id, expiresAt: result.session.expiresAt },
    activeOrganizationId: result.session.activeOrganizationId,
  };
};

/** Banido agora: `ban_expires` vazio é para sempre. */
export const isBanned = (row: { banned: boolean; banExpires: Date | null }) =>
  row.banned && (!row.banExpires || row.banExpires > new Date());

/**
 * O usuário em nome de quem o principal age, lido no banco a cada chamada: banir ou excluir a conta
 * vale na hora. `null`: não existe, está banido, ou o principal é do portal, que tem outra autenticação.
 * A organização é a do principal, nunca a última que a pessoa abriu.
 */
export async function resolvePrincipal(principal: ToolPrincipal): Promise<ResolvedSession | null> {
  if (principal.scope === "portal" || !principal.userId) return null;
  if ((principal.scope === "tenant") !== (principal.tenantId !== null)) return null;

  const [row] = await getDb()
    .select({
      id: userTable.id,
      email: userTable.email,
      name: userTable.name,
      emailVerified: userTable.emailVerified,
      role: userTable.role,
      twoFactorEnabled: userTable.twoFactorEnabled,
      banned: userTable.banned,
      banExpires: userTable.banExpires,
    })
    .from(userTable)
    .where(eq(userTable.id, principal.userId));
  if (!row || isBanned(row)) return null;

  return {
    user: toAuthUser({ user: row, session: {} }),
    session: {
      id: `${principal.via}:${principal.viaId}`,
      // Não há sessão a vencer: vale por esta chamada.
      expiresAt: new Date(Date.now() + 60_000),
    },
    activeOrganizationId: principal.tenantId,
  };
}

/**
 * O telefone da conta vale para esta sessão? `true` segue. Só é chamado com
 * `PHONE_VERIFICATION_REQUIRED=true` e fora da lista do que passa (`src/api/phone-gate.ts`).
 */
export type PhoneGate = (user: AuthUser, activeOrganizationId: string | null) => Promise<boolean>;

/** O padrão: desligado pela variável, ou o predicado da T3 (`src/lib/phone/gate.ts`). */
export const defaultPhoneGate: PhoneGate = async (user, activeOrganizationId) =>
  !phoneVerificationRequired() || teamPhoneGatePasses(user.id, activeOrganizationId);

/**
 * Exige sessão válida e, com `EMAIL_VERIFICATION_REQUIRED`, e-mail verificado; depois, com
 * `PHONE_VERIFICATION_REQUIRED`, telefone que vale na organização ativa. O gate do `ProtectedRoute`
 * roda no cliente e não protege dados: toda rota privada da API deve usar este middleware.
 *
 * Ordem das recusas: 401 sem cookie; 503 com o Auth fora; 401 sessão inválida; 403
 * `EMAIL_NOT_VERIFIED`; 403 `PHONE_UNVERIFIED`. O e-mail vem antes: quem não provou o e-mail não
 * chega a saber nada do telefone, e nem as rotas que confirmam o telefone abrem sem ele.
 * Falha fechada: se o Auth ou o banco estiverem indisponíveis, a rota não abre.
 *
 * Com um principal (`runAs`, só em processo), quem responde é ele, e o cookie nem é olhado: as demais
 * recusas são as mesmas. `Authorization: Bearer` nunca abre rota nenhuma daqui.
 *
 * O da plataforma para já aqui, fora das leituras de `PLATFORM_READABLE`: assim nenhuma rota abre para
 * ele por não ter `requireTenant` nem `requirePlatform`. O de portal não abre nenhuma: a dele é
 * `requirePortalAuth`.
 */
export function createRequireAuth(
  resolve: ResolveSession,
  /** `EMAIL_VERIFICATION_REQUIRED`, lido a cada requisição (os testes trocam). */
  verificationRequired: () => boolean = () => getEnv().EMAIL_VERIFICATION_REQUIRED,
  phoneGate: PhoneGate = defaultPhoneGate,
) {
  return createMiddleware<AuthEnv>(async (c, next) => {
    const { headers } = c.req.raw;

    const principal = currentPrincipal();

    if (principal?.scope === "platform" && !isPlatformRead(c.req.method, c.req.path)) {
      return c.json(ASSISTANT_NOT_ALLOWED, 403);
    }

    // Sem cookie não há o que consultar: o Auth e o banco nem são chamados.
    if (!principal && !getSessionCookie(headers, { cookiePrefix: AUTH_COOKIE_PREFIX })) {
      return c.json({ error: "Autenticação necessária." }, 401);
    }

    let resolved: ResolvedSession | null;

    try {
      resolved = principal ? await resolvePrincipal(principal) : await resolve(headers);
    } catch (error) {
      logError("Falha ao validar sessão", error);
      return c.json({ error: "Autenticação indisponível." }, 503);
    }

    if (!resolved) {
      return c.json({ error: "Sessão inválida ou expirada." }, 401);
    }

    if (!resolved.user.emailVerified && verificationRequired()) {
      return c.json(
        { error: "Confirme seu e-mail para entrar.", code: "EMAIL_NOT_VERIFIED" },
        403,
      );
    }

    const activeOrganizationId = resolved.activeOrganizationId ?? null;

    // A sessão personificada responde pelo telefone da conta personificada: o suporte vê a mesma
    // tela que ela, e não confirma nem reenvia nada (`blockWhileImpersonating`).
    if (!teamPhonePendingAllowed(c)) {
      let passes: boolean;

      try {
        passes = await phoneGate(resolved.user, activeOrganizationId);
      } catch (error) {
        logError("Falha ao conferir o telefone da conta", error);
        return c.json({ error: "Autenticação indisponível." }, 503);
      }

      if (!passes) return c.json(PHONE_UNVERIFIED, 403);
    }

    c.set("user", resolved.user);
    c.set("session", resolved.session);
    c.set("activeOrganizationId", activeOrganizationId);

    const { impersonatedBy } = resolved.user;

    if (impersonatedBy) await withImpersonator(impersonatedBy, next);
    else await next();
  });
}

export const requireAuth = createRequireAuth(resolveSession);

const PLATFORM_STAFF: PlatformRole[] = ["platform_owner", "platform_support"];

/** Em produção, papel de plataforma sem 2FA não entra: é a conta mais visada do sistema. */
export function missingPlatform2fa(user: AuthUser) {
  return (
    process.env.NODE_ENV === "production" &&
    PLATFORM_STAFF.includes(user.platformRole) &&
    !user.twoFactorEnabled
  );
}

/** Quem pode agir pela plataforma: a conexão MCP dela e o assistente do `/admin`. Agente, nunca. */
const PLATFORM_VIAS: readonly ToolPrincipal["via"][] = ["mcp", "assistant"];

/**
 * O principal que alcança `/api/admin/*`: o da plataforma, em um `GET` da lista, agindo pelo proprietário
 * com o 2FA ligado. O 2FA vale com qualquer `NODE_ENV`, ao contrário da tela.
 */
const platformPrincipalPasses = (
  { scope, via }: ToolPrincipal,
  { platformRole, twoFactorEnabled }: AuthUser,
  { method, path }: { method: string; path: string },
) =>
  scope === "platform" &&
  PLATFORM_VIAS.includes(via) &&
  isPlatformRead(method, path) &&
  platformRole === "platform_owner" &&
  twoFactorEnabled;

/**
 * Vem depois de `requireAuth`. Restrinja a `platform_owner` nas rotas que o suporte
 * não pode usar. As rotas `/api/auth/two-factor/*` ficam de fora, e por elas se ativa o 2FA.
 *
 * Assistente só passa com o escopo da plataforma, e só para ler: ver `platformPrincipalPasses`.
 */
export function requirePlatform(roles: PlatformRole[] = PLATFORM_STAFF) {
  return createMiddleware<AuthEnv>(async (c, next) => {
    const principal = currentPrincipal();
    if (principal && !platformPrincipalPasses(principal, c.get("user"), c.req)) {
      return c.json(ASSISTANT_NOT_ALLOWED, 403);
    }

    if (!roles.includes(c.get("user").platformRole)) {
      return c.json(
        { error: "Acesso restrito à plataforma.", code: "PLATFORM_FORBIDDEN" },
        403,
      );
    }

    if (missingPlatform2fa(c.get("user"))) {
      return c.json(
        {
          error: "Ative a verificação em duas etapas para usar a administração.",
          code: "PLATFORM_2FA_REQUIRED",
        },
        403,
      );
    }

    await next();
  });
}
