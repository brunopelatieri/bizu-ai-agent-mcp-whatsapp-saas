import { eq } from "drizzle-orm";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { resolveSession } from "@/api/auth";
import { jsonBodyLimit, jsonBodyLimitOf, MINUTE } from "@/api/guards";
import { logError } from "@/api/log";
import { clientKey, createLimiter, rateLimit } from "@/api/rate-limit";
import { getDb } from "@/db";
import { oauthClient } from "@/db/schema";
import { getEnv } from "@/lib/env";
import {
  allowedClient,
  allowedDcrRedirect,
  allowedOrigin,
  appOrigin,
  dcrEnabled,
  isDocumentClient,
  resource,
} from "@/lib/mcp/config";
import { currentConnection } from "@/lib/mcp/connections";
import { answerMcp } from "@/lib/mcp/server";
import { KeysUnavailable, verifyToken } from "@/lib/mcp/token";
import { forward, oauthError, revokeRoute, tokenRoute } from "@/lib/mcp/token-routes";

/**
 * O que os servidores dos aplicativos chamam, montado antes do `csrfGuard`: chegam sem `Origin` e sem
 * cookie, e nada aqui autentica por cookie. A exceção é o `authorize`, que é navegação da pessoa: aqui
 * ele só é conferido, e segue para o Better Auth pelo caminho de sempre.
 */
export const publicRoutes = new Hono();

const notFound = (c: Context) => c.json({ error: "Não encontrado." }, 404);

/** Tudo o que é do módulo. Com ele desligado, nada disto existe. */
const OWNED = [
  "/api/mcp",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/api/mcp",
  "/.well-known/oauth-authorization-server/api/auth",
  "/api/auth/.well-known/*",
  "/api/auth/jwks",
  "/api/auth/token",
  "/api/auth/oauth2/*",
  "/api/auth/admin/oauth2/*",
];
const whenEnabled = createMiddleware(async (c, next) =>
  getEnv().MCP_ENABLED ? next() : notFound(c),
);
for (const path of OWNED) publicRoutes.use(path, whenEnabled);

// --- Descoberta -------------------------------------------------------------------------------------

const metadataLimit = rateLimit({ name: "mcp-metadata", limit: 60, windowMs: MINUTE });

async function metadata(c: Context) {
  const response = await forward(c);
  if (!response.ok) return response;

  const body = (await response.json()) as Record<string, unknown>;
  // Vazio, o campo confunde o aplicativo que só olha se ele existe.
  const dpop = body.dpop_signing_alg_values_supported;
  if (Array.isArray(dpop) && dpop.length === 0) delete body.dpop_signing_alg_values_supported;

  return c.json(body, 200, { "Cache-Control": "public, max-age=300" });
}

for (const path of [
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/api/mcp",
  "/.well-known/oauth-authorization-server/api/auth",
  "/api/auth/.well-known/oauth-authorization-server",
  "/api/auth/jwks",
]) {
  publicRoutes.get(path, metadataLimit, metadata);
}

// --- Autorização ------------------------------------------------------------------------------------

const authorizeLimit = createLimiter({ name: "mcp-authorize", limit: 30, windowMs: MINUTE });
const newClientByIp = createLimiter({ name: "mcp-client-ip", limit: 5, windowMs: MINUTE });
const newClientByOrigin = createLimiter({ name: "mcp-client-origin", limit: 10, windowMs: MINUTE });

const AUTHORIZE = "/api/auth/oauth2/authorize";
const SINGLE = ["client_id", "redirect_uri", "response_type", "scope", "resource"];

async function knownClient(clientId: string) {
  const [row] = await getDb()
    .select({ id: oauthClient.id })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId));
  return row !== undefined;
}

/** O que há de errado com o pedido, antes de a biblioteca buscar o documento ou redirecionar. */
async function authorizeProblem(query: URLSearchParams) {
  if (SINGLE.some((name) => query.getAll(name).length !== 1 || !query.get(name))) {
    return "Envie client_id, redirect_uri, response_type, scope e resource, uma vez cada.";
  }
  // Pedido por referência ou assinado traria parâmetros que ninguém conferiu.
  if (query.has("request") || query.has("request_uri")) return "Formato de pedido não aceito.";
  if (query.get("resource") !== resource()) return "Recurso desconhecido.";

  const clientId = query.get("client_id") ?? "";
  const allowed = isDocumentClient(clientId)
    ? allowedClient(clientId)
    : allowedDcrRedirect(query.get("redirect_uri") ?? "") && (await knownClient(clientId));
  return allowed ? null : "Aplicativo não aceito.";
}

/**
 * Sem sessão, a biblioteca manda ao `/login` a consulta assinada, que o login do Bizu descartaria.
 * Ele retoma pelo `next` de sempre, com o pedido original: sem assinatura (nada vence no meio do 2FA)
 * e sem `prompt` nem `max_age`, que com a sessão já aberta voltariam ao login para sempre.
 */
function resumeByNext(c: Context) {
  const location = c.res.headers.get("Location");
  if (!location) return;
  const target = new URL(location, appOrigin());
  if (target.origin !== appOrigin() || target.pathname !== "/login") return;

  const query = new URL(c.req.url).searchParams;
  for (const name of [...query.keys()]) {
    if (["prompt", "max_age", "exp", "sig"].includes(name) || name.startsWith("ba_")) {
      query.delete(name);
    }
  }
  c.header("Location", `/login?next=${encodeURIComponent(`${AUTHORIZE}?${query}`)}`);
}

/**
 * Confere e limita. Erro aqui é sempre 400, nunca redirecionamento: o endereço de volta ainda não foi
 * provado. O pedido segue para `authRoutes`, com as guardas de `/api/auth/*`.
 */
publicRoutes.get(AUTHORIZE, async (c, next) => {
  try {
    const session = c.req.header("Cookie") ? await resolveSession(c.req.raw.headers) : null;
    const person = await authorizeLimit(session ? `user:${session.user.id}` : `ip:${clientKey(c)}`);
    if (!person.allowed) return tooManyRequests(person.retryAfter);

    const query = new URL(c.req.url).searchParams;
    const problem = await authorizeProblem(query);
    if (problem) return oauthError("invalid_request", problem);

    const clientId = query.get("client_id") ?? "";
    if (isDocumentClient(clientId) && !(await knownClient(clientId))) {
      // O IP primeiro: um só endereço não gasta a cota de busca de todos.
      const byIp = await newClientByIp(clientKey(c));
      if (!byIp.allowed) return tooManyRequests(byIp.retryAfter);
      const byOrigin = await newClientByOrigin(new URL(clientId).origin);
      if (!byOrigin.allowed) return tooManyRequests(byOrigin.retryAfter);
    }
  } catch (error) {
    logError("Falha ao conferir a autorização de assistente", error);
    return c.json({ error: "Autenticação indisponível." }, 503);
  }

  await next();
  resumeByNext(c);
});

const tooManyRequests = (retryAfter: number) =>
  oauthError("temporarily_unavailable", "Muitas tentativas.", 429, {
    "Retry-After": String(retryAfter),
  });

const guarded = (route: (c: Context) => Promise<Response>) => async (c: Context) => {
  try {
    return await route(c);
  } catch (error) {
    logError("Falha na rota de token de assistente", error);
    return oauthError("temporarily_unavailable", "Indisponível.", 503, { "Retry-After": "5" });
  }
};

publicRoutes.post("/api/auth/oauth2/token", jsonBodyLimit, guarded(tokenRoute));
publicRoutes.post("/api/auth/oauth2/revoke", jsonBodyLimit, guarded(revokeRoute));

/**
 * Registro dinâmico, só com `MCP_DCR_ORIGINS`. O corpo é remontado: o que o aplicativo pedir além disto
 * (pular o consentimento, segredo, outro método) não chega à biblioteca.
 */
publicRoutes.post(
  "/api/auth/oauth2/register",
  rateLimit({ name: "mcp-register", limit: 5, windowMs: MINUTE }),
  jsonBodyLimit,
  guarded(async (c) => {
    if (!dcrEnabled()) return notFound(c);

    const asked = (await c.req.json().catch(() => null)) as Record<string, unknown> | null;
    const redirects = asked?.redirect_uris;
    if (
      !Array.isArray(redirects) ||
      redirects.length === 0 ||
      redirects.length > 10 ||
      !redirects.every((uri) => typeof uri === "string" && allowedDcrRedirect(uri))
    ) {
      return oauthError("invalid_redirect_uri", "Endereço de retorno não aceito.");
    }

    const name = asked?.client_name;
    return forward(
      c,
      JSON.stringify({
        redirect_uris: redirects,
        client_name: typeof name === "string" ? name.slice(0, 100) : undefined,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
    );
  }),
);

// O resto do provedor é 404 também aqui, na borda: a rota nova de uma versão nova nasce fechada.
// Só o `authorize`, já conferido acima, segue para `authRoutes`.
for (const path of OWNED.filter((path) => path.startsWith("/api/auth/"))) {
  publicRoutes.all(path, (c, next) =>
    c.req.method === "GET" && c.req.path === AUTHORIZE ? next() : notFound(c),
  );
}

// --- O recurso --------------------------------------------------------------------------------------

const httpCalls = createLimiter({
  name: "mcp-http",
  limit: () => 3 * getEnv().MCP_RATE_PER_MIN,
  windowMs: MINUTE,
});

const challenge = (extra = "") =>
  `Bearer ${extra}resource_metadata="${appOrigin()}/.well-known/oauth-protected-resource/api/mcp", scope="mcp:read"`;

const rpcError = (status: number, message: string, headers: Record<string, string> = {}) =>
  Response.json(
    { jsonrpc: "2.0", error: { code: -32000, message }, id: null },
    { status, headers: { "Cache-Control": "no-store", ...headers } },
  );

const unauthorized = () => rpcError(401, "Não autorizado.", { "WWW-Authenticate": challenge() });

const BEARER = /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/i;

publicRoutes.all("/api/mcp", jsonBodyLimitOf(1024 * 1024), async (c) => {
  if (c.req.method !== "POST") return rpcError(405, "Método não permitido.", { Allow: "POST" });

  const origin = c.req.header("Origin");
  if (origin !== undefined && !allowedOrigin(origin)) return rpcError(403, "Origem não permitida.");

  const token = BEARER.exec(c.req.header("Authorization") ?? "")?.[1];
  if (!token) return unauthorized();

  try {
    const claims = await verifyToken(token);
    const connection = claims && (await currentConnection(claims));
    if (!claims || !connection) return unauthorized();

    if (!claims.scopes.includes("mcp:read")) {
      return rpcError(403, "Escopo insuficiente.", {
        "WWW-Authenticate": challenge('error="insufficient_scope", '),
      });
    }

    const { allowed, retryAfter } = await httpCalls(connection.id);
    if (!allowed) return rpcError(429, "Muitas chamadas.", { "Retry-After": String(retryAfter) });

    const response = await answerMcp(c.req.raw, connection, claims);
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    return new Response(response.body, { status: response.status, headers });
  } catch (error) {
    if (!(error instanceof KeysUnavailable)) logError("Falha no pedido de assistente", error);
    else logError("Chaves de assinatura indisponíveis", error);
    return rpcError(503, "Indisponível.", { "Retry-After": "5" });
  }
});
