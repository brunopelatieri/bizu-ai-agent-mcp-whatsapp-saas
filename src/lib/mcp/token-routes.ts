import { sql } from "drizzle-orm";
import type { Context } from "hono";
import { logError } from "@/api/log";
import { clientKey, createLimiter } from "@/api/rate-limit";
import { getDb } from "@/db";
import { nestedSection } from "@/db/nested-section";
import type { Tx } from "@/db/rls";
import { CLIENT_IP_HEADER } from "@/lib/auth/constants";
import { revokeConnections } from "@/lib/auth/mcp-connections";
import { getAuth } from "@/lib/auth/server";
import { appOrigin } from "@/lib/mcp/config";
import {
  activateConnection,
  connectionOfSpentCode,
  dropGrants,
  findRefresh,
  tokenHash,
} from "@/lib/mcp/connections";
import { notifyConnected } from "@/lib/mcp/notify";
import { issuedConnection } from "@/lib/mcp/token";

/**
 * `token` e `revoke`: a biblioteca autentica o aplicativo e emite; aqui ficam a ativação da conexão, a
 * fila de renovação e a contenção do refresh copiado (`docs/context/tech/31-mcp.md`, "Renovação").
 */

const NO_STORE = { "Cache-Control": "no-store", Pragma: "no-cache" };

export const oauthError = (
  error: string,
  description: string,
  status = 400,
  headers: Record<string, string> = {},
) =>
  Response.json(
    { error, error_description: description },
    { status, headers: { ...NO_STORE, ...headers } },
  );

const invalidGrant = () => oauthError("invalid_grant", "A autorização não vale mais.");

/**
 * Entrega à biblioteca só o que ela precisa. Sem `Cookie`: a rota é do servidor do aplicativo, e a
 * sessão de um navegador nunca participa.
 */
export function forward(c: Context, body?: string) {
  const headers = new Headers({ [CLIENT_IP_HEADER]: clientKey(c) });
  for (const name of ["accept", "authorization", "content-type", "user-agent"]) {
    const value = c.req.header(name);
    if (value) headers.set(name, value);
  }
  const { pathname, search } = new URL(c.req.url);

  return getAuth().handler(
    new Request(`${appOrigin()}${pathname}${search}`, { method: c.req.method, headers, body }),
  );
}

/**
 * Só formulário, e cada campo uma vez (`resource` pode repetir). A biblioteca aceita outros formatos, e
 * por eles o refresh passaria sem as conferências daqui.
 */
async function readForm(c: Context) {
  if (!/^application\/x-www-form-urlencoded\s*(;|$)/i.test(c.req.header("content-type") ?? "")) {
    return null;
  }
  const body = await c.req.text();
  const form = new URLSearchParams(body);
  const names = [...form.keys()].filter((name) => name !== "resource");

  return new Set(names).size === names.length ? { body, form } : null;
}

const badForm = () =>
  oauthError("invalid_request", "Envie um formulário, com cada campo uma vez.");

/** Sem espaço nem prefixo: a biblioteca tira `Bearer ` do valor, e o hash daqui não o acharia. */
const TOKEN = /^[\w.~-]{1,8192}$/;

const presented = createLimiter({ name: "mcp-token", limit: 10, windowMs: 60_000 });

async function tooMany(credential: string) {
  const { allowed, retryAfter } = await presented(tokenHash(credential));
  return allowed
    ? null
    : oauthError("temporarily_unavailable", "Muitas tentativas.", 429, {
        "Retry-After": String(retryAfter),
      });
}

type Refresh = NonNullable<Awaited<ReturnType<typeof findRefresh>>>;

/** Folga para não entregar à biblioteca um refresh cuja tolerância acaba no caminho. */
const MARGIN_MS = 2_000;

const isSpent = ({ revoked, rotatedAt }: Refresh) => revoked !== null || rotatedAt !== null;

/** Já trocado (ou revogado) e fora da tolerância: alguém o guardou. */
const isReplay = (refresh: Refresh) =>
  isSpent(refresh) && (refresh.replayExpiresAt?.getTime() ?? 0) - MARGIN_MS <= Date.now();

/**
 * Um pedido por vez para o mesmo refresh, em todas as réplicas: sem a fila, de três renovações
 * simultâneas só uma passa. A biblioteca grava por outra conexão do pool, então a seção conta no teto de
 * `nestedSection`. Refresh desconhecido não entra na fila: não segura conexão nenhuma.
 */
async function oneAtATime<T>(token: string, run: (refresh: Refresh | undefined) => Promise<T>) {
  if (!(await findRefresh(getDb(), token))) return run(undefined);

  return nestedSection(() =>
    getDb().transaction(async (tx: Tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtextextended(${`mcp.refresh:${tokenHash(token)}`}, 0))`,
      );
      return run(await findRefresh(tx, token));
    }),
  );
}

/** Derruba só a conexão do refresh copiado. A biblioteca derrubaria a pessoa em toda organização. */
const contain = ({ referenceId }: Refresh, c: Context, reason: "replay" | "app" = "replay") =>
  referenceId
    ? revokeConnections({ id: referenceId }, { reason, ip: clientKey(c) })
    : Promise.resolve(0);

async function renew(c: Context, body: string, token: string) {
  const outcome = await oneAtATime(token, async (refresh) =>
    refresh && isReplay(refresh) ? refresh : forward(c, body),
  );
  if (outcome instanceof Response) return outcome;

  // Depois de soltar a trava: revogar pede outra conexão do pool.
  await contain(outcome, c);
  return invalidGrant();
}

async function exchangeCode(c: Context, body: string, code: string) {
  // Código que já virou token e voltou: alguém o copiou. A biblioteca só apagaria o refresh, e o token
  // de acesso seguiria valendo.
  const spent = await connectionOfSpentCode(code);
  if (spent) {
    await revokeConnections({ id: spent }, { reason: "replay", ip: clientKey(c) });
    return invalidGrant();
  }

  const response = await forward(c, body);
  if (!response.ok) return response;

  const answer = (await response.clone().json()) as { access_token?: unknown };
  const connectionId = issuedConnection(answer.access_token);
  if (!connectionId) {
    logError("Token de assistente sem conexão", new Error("claim conn ausente"));
    return oauthError("server_error", "Não foi possível concluir.", 500);
  }

  let active = false;
  try {
    active = await activateConnection(connectionId);
  } finally {
    // Os tokens não saem daqui: o refresh já gravado também não pode sobrar.
    if (!active) await dropGrants(connectionId);
  }

  if (!active) return invalidGrant();
  await notifyConnected(connectionId);
  return response;
}

export async function tokenRoute(c: Context) {
  const input = await readForm(c);
  if (!input) return badForm();

  const { body, form } = input;
  const grant = form.get("grant_type");
  if (grant !== "authorization_code" && grant !== "refresh_token") {
    return oauthError("unsupported_grant_type", "Tipo de autorização não aceito.");
  }

  const credential = form.get(grant === "refresh_token" ? "refresh_token" : "code") ?? "";
  if (!TOKEN.test(credential)) return invalidGrant();

  const limited = await tooMany(credential);
  if (limited) return limited;

  return grant === "refresh_token" ? renew(c, body, credential) : exchangeCode(c, body, credential);
}

/**
 * Revoga a conexão só se a biblioteca aceitou o aplicativo: aí o refresh fica marcado. O refresh já
 * trocado nem chega a ela, também na tolerância: ela derrubaria a pessoa em toda organização.
 */
export async function revokeRoute(c: Context) {
  const input = await readForm(c);
  if (!input) return badForm();

  const token = input.form.get("token") ?? "";
  if (!TOKEN.test(token)) return oauthError("invalid_request", "Token inválido.");

  const limited = await tooMany(token);
  if (limited) return limited;

  const outcome = await oneAtATime(token, async (refresh) => {
    if (refresh && isSpent(refresh)) return { spent: refresh, response: null, dropped: null };
    const response = await forward(c, input.body);
    // Lido por fora da transação: quem marcou foi a biblioteca, em outra conexão.
    const after = refresh && response.ok ? await findRefresh(getDb(), token) : undefined;
    const accepted = refresh !== undefined && response.ok && (!after || after.revoked !== null);
    return { spent: null, response, dropped: accepted ? refresh.referenceId : null };
  });

  if (outcome.spent) {
    await contain(outcome.spent, c, isReplay(outcome.spent) ? "replay" : "app");
    return new Response(null, { status: 200, headers: NO_STORE });
  }
  if (outcome.dropped) {
    await revokeConnections({ id: outcome.dropped }, { reason: "app", ip: clientKey(c) });
  }
  return outcome.response;
}
