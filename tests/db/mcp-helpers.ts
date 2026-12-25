import { createHash, randomBytes, randomInt, randomUUID } from "node:crypto";
import { type CryptoKey, exportJWK, generateKeyPair, SignJWT } from "jose";
import type postgres from "postgres";
import { expect } from "vitest";
import { api } from "@/api/app";
import { setClientTransportForTests } from "@/lib/mcp/auth";
import { MCP_PLATFORM_TERMS_VERSION, MCP_TERMS_VERSION } from "@/lib/mcp/terms";
import { phoneValues } from "@/lib/phone/columns";
import { uniquePhone } from "./phone-helpers";
import { APP_ORIGIN, addMember, call, createTenant, createUser, type TestUser } from "./tenant-helpers";

/** Um aplicativo de assistente roteirizado: OAuth e MCP, sem rede. */

export const APP_BASE = APP_ORIGIN;
export const ISSUER = `${APP_ORIGIN}/api/auth`;
export const RESOURCE = `${APP_ORIGIN}/api/mcp`;
export const CLAUDE = "https://claude.ai/oauth/mcp-oauth-client-metadata";
export const CLAUDE_CODE = "https://claude.ai/oauth/claude-code-client-metadata";
export const CHATGPT = "https://chatgpt.com/oauth/client.json";
const CHATGPT_JWKS = "https://chatgpt.com/oauth/jwks.json";
const CONSENT_PAGE = "/autorizar-assistente";

/** O que cada aplicativo publica (lido em 2026-12-24); a chave do ChatGPT é uma nossa. */
export const documents: Record<string, Record<string, unknown>> = {
  [CLAUDE]: {
    client_id: CLAUDE,
    client_name: "Claude",
    client_uri: "https://claude.ai",
    redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
    grant_types: [
      "authorization_code",
      "refresh_token",
      "urn:ietf:params:oauth:grant-type:jwt-bearer",
    ],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  },
  [CLAUDE_CODE]: {
    client_id: CLAUDE_CODE,
    client_name: "Claude Code",
    client_uri: "https://claude.ai",
    application_type: "native",
    redirect_uris: ["http://localhost/callback", "http://127.0.0.1/callback"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "none",
  },
  [CHATGPT]: {
    client_id: CHATGPT,
    client_name: "ChatGPT",
    client_uri: "https://chatgpt.com/",
    redirect_uris: ["https://chatgpt.com/connector_platform_oauth_redirect"],
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
    token_endpoint_auth_method: "private_key_jwt",
    token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
    jwks_uri: CHATGPT_JWKS,
  },
};

let signing: { privateKey: CryptoKey; jwk: Record<string, unknown> } | undefined;

async function chatgptKey() {
  if (!signing) {
    const { privateKey, publicKey } = await generateKeyPair("RS256");
    signing = {
      privateKey,
      jwk: { ...(await exportJWK(publicKey)), kid: "teste-1", alg: "RS256", use: "sig" },
    };
  }
  return signing;
}

/** Endereços buscados desde `fakeTransport`: prova que ninguém fora da lista gera busca. */
export const fetched: string[] = [];

export async function fakeTransport() {
  const { jwk } = await chatgptKey();
  fetched.length = 0;
  setClientTransportForTests((async (url: unknown) => {
    fetched.push(String(url));
    const body = String(url) === CHATGPT_JWKS ? { keys: [jwk] } : documents[String(url)];
    return body
      ? Response.json(body, { headers: { "Cache-Control": "max-age=300" } })
      : new Response("", { status: 404 });
  }) as never);
}

let ip = randomInt(0, 60_000);

/** Pedido do servidor do aplicativo: sem `Cookie` e sem `Origin`. */
export function raw(
  method: string,
  path: string,
  init: { headers?: Record<string, string>; body?: string } = {},
) {
  ip += 1;
  return api.request(path, {
    method,
    headers: { "X-Forwarded-For": `10.77.${(ip >> 8) & 255}.${ip & 255}`, ...init.headers },
    body: init.body,
  });
}

export const form = (
  path: string,
  data: Record<string, string>,
  headers: Record<string, string> = {},
) =>
  raw("POST", path, {
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(data).toString(),
  });

export type AuthorizeRequest = {
  verifier: string;
  query: URLSearchParams;
  redirect: string;
  clientId: string;
};

/** `null` tira o parâmetro. */
export function authorizeRequest(
  clientId: string,
  changes: Record<string, string | null> = {},
): AuthorizeRequest {
  const verifier = randomBytes(32).toString("base64url");
  const declared = documents[clientId]?.redirect_uris as string[] | undefined;
  const redirect = changes.redirect_uri ?? declared?.[0] ?? "";
  const query = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirect,
    state: randomUUID(),
    scope: "mcp:read mcp:write mcp:delete offline_access",
    resource: RESOURCE,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
  });
  for (const [name, value] of Object.entries(changes)) {
    if (value === null) query.delete(name);
    else query.set(name, value);
  }
  return { verifier, query, redirect, clientId };
}

export const openAuthorize = (request: AuthorizeRequest | string, cookie?: string) =>
  call(
    "GET",
    `/api/auth/oauth2/authorize?${typeof request === "string" ? request : request.query}`,
    { cookie },
  );

/** O pedido assinado que a tela de consentimento recebe na consulta. */
export async function signedRequest(request: AuthorizeRequest, cookie: string) {
  const response = await openAuthorize(request, cookie);
  const location = response.headers.get("location") ?? "";
  expect(location.split("?")[0].replace(APP_ORIGIN, "")).toBe(CONSENT_PAGE);
  return location.slice(location.indexOf("?") + 1);
}

export type Choices = {
  tenantId?: string;
  writeEnabled?: boolean;
  deleteEnabled?: boolean;
  sets?: string[];
  termsVersion?: string;
  scope?: string;
  accept?: boolean;
};

export const answer = (
  signed: string,
  cookie: string | undefined,
  choices: Choices,
  origin?: string,
) =>
  call("POST", "/api/me/assistants/authorization", {
    cookie,
    origin,
    body: {
      request: signed,
      accept: true,
      ...(choices.scope === "platform"
        ? { termsVersion: MCP_PLATFORM_TERMS_VERSION }
        : {
            scope: "tenant",
            writeEnabled: false,
            deleteEnabled: false,
            sets: [],
            termsVersion: MCP_TERMS_VERSION,
          }),
      ...choices,
    },
  });

/** `authorize` → tela → botão. Exige que dê certo. */
export async function approve(request: AuthorizeRequest, cookie: string, choices: Choices) {
  const response = await answer(await signedRequest(request, cookie), cookie, choices);
  expect(response.status, await response.clone().text()).toBe(200);

  const { url } = (await response.json()) as { url: string };
  expect(url.startsWith(request.redirect)).toBe(true);
  const code = new URL(url).searchParams.get("code");
  if (!code) throw new Error("o retorno veio sem código");
  return { url, code };
}

/** Autenticação do ChatGPT na troca do código: chave própria. */
export async function assertion(clientId = CHATGPT, claims: { aud?: string; jti?: string } = {}) {
  const { privateKey } = await chatgptKey();
  return {
    client_assertion_type: "urn:ietf:params:oauth:client-assertion-type:jwt-bearer",
    client_assertion: await new SignJWT({})
      .setProtectedHeader({ alg: "RS256", kid: "teste-1" })
      .setIssuer(clientId)
      .setSubject(clientId)
      .setAudience(claims.aud ?? `${ISSUER}/oauth2/token`)
      .setJti(claims.jti ?? randomUUID())
      .setIssuedAt()
      .setExpirationTime("2m")
      .sign(privateKey),
  };
}

export type Tokens = {
  access_token: string;
  refresh_token: string;
  token_type: string;
  expires_in: number;
  scope: string;
};

export const exchange = (
  request: AuthorizeRequest,
  code: string,
  extra: Record<string, string> = {},
) =>
  form("/api/auth/oauth2/token", {
    grant_type: "authorization_code",
    code,
    code_verifier: request.verifier,
    redirect_uri: request.redirect,
    client_id: request.clientId,
    resource: RESOURCE,
    ...extra,
  });

export const renew = (clientId: string, refreshToken: string, extra: Record<string, string> = {}) =>
  form("/api/auth/oauth2/token", {
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
    resource: RESOURCE,
    ...extra,
  });

export const revoke = (clientId: string, token: string, extra: Record<string, string> = {}) =>
  form("/api/auth/oauth2/revoke", { token, client_id: clientId, ...extra });

/** Um plano só deste cenário: os do seed são de todos os testes. */
export async function givePlan(
  owner: postgres.Sql,
  tenantId: string,
  { limit = null, features = ["mcp"] }: { limit?: number | null; features?: string[] },
) {
  const limits = limit === null ? {} : { mcp_connections: limit };
  const [plan] = await owner<{ id: string }[]>`
    insert into plan (slug, name, limits, features)
    values (${`mcp-teste-${randomUUID()}`}, 'Plano MCP teste', ${owner.json(limits)}, ${features})
    returning id
  `;
  const rows = await asOwner(owner, async (tx) => [
    ...(await tx`update subscription set plan_id = ${plan?.id} where tenant_id = ${tenantId} returning id`),
  ]);
  if (rows.length === 0) throw new Error("organização sem assinatura");
}

export const dropPlans = (owner: postgres.Sql) =>
  asOwner(
    owner,
    (tx) => tx`
      delete from plan p where p.name = 'Plano MCP teste'
        and not exists (select 1 from subscription s where s.plan_id = p.id)
    `,
  );

/** O fluxo inteiro, até os tokens. */
export async function connect(clientId: string, cookie: string, choices: Choices) {
  const request = authorizeRequest(clientId);
  const { code } = await approve(request, cookie, choices);
  const response = await exchange(request, code, clientId === CHATGPT ? await assertion() : {});
  expect(response.status, await response.clone().text()).toBe(200);

  const tokens = (await response.json()) as Tokens;
  return { request, tokens, connectionId: claimsOf(tokens.access_token).conn as string };
}

export const claimsOf = (token: string) =>
  JSON.parse(Buffer.from(token.split(".")[1] ?? "", "base64url").toString()) as Record<
    string,
    unknown
  >;

export const listTools = { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} };
export const callContext = {
  jsonrpc: "2.0",
  id: 2,
  method: "tools/call",
  params: { name: "contexto_da_conexao", arguments: {} },
};

export const mcp = (
  token: string | null,
  body: unknown = listTools,
  headers: Record<string, string> = {},
) =>
  raw("POST", "/api/mcp", {
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: JSON.stringify(body),
  });

/** O protocolo responde em JSON ou em um evento só (`data: {…}`), à escolha da biblioteca. */
export async function rpc<T>(response: Response) {
  const body = await response.text();
  const data = body.startsWith("{") ? body : (/^data: (.+)$/m.exec(body)?.[1] ?? "null");
  return (JSON.parse(data) as { result: T }).result;
}

/** O que `contexto_da_conexao` respondeu. */
export async function contextOf(token: string) {
  const response = await mcp(token, callContext);
  expect(response.status, await response.clone().text()).toBe(200);
  const result = await rpc<{ isError?: boolean; content: { text: string }[] }>(response);
  expect(result.isError ?? false).toBe(false);
  return JSON.parse(result.content[0]?.text ?? "null") as Record<string, unknown>;
}

/** Liga o recurso direto no banco: a tela do owner é da M1b. */
export async function enableAssistants(
  owner: postgres.Sql,
  tenantId: string,
  ceiling: {
    enabled?: boolean;
    write?: boolean;
    delete?: boolean;
    sets?: string[];
    personalData?: boolean;
  } = {},
) {
  await owner.begin(async (tx) => {
    await tx`select set_config('app.bypass_tenant', 'on', true)`;
    await tx`
      insert into mcp_tenant_setting (
        tenant_id, enabled, write_enabled, delete_enabled, sets, personal_data_enabled,
        terms_version, terms_accepted_at
      ) values (
        ${tenantId}, ${ceiling.enabled ?? true}, ${ceiling.write ?? false},
        ${ceiling.delete ?? false}, ${ceiling.sets ?? []}, ${ceiling.personalData ?? false},
        ${MCP_TERMS_VERSION}, now()
      )
      on conflict (tenant_id) do update set
        enabled = excluded.enabled, write_enabled = excluded.write_enabled,
        delete_enabled = excluded.delete_enabled, sets = excluded.sets,
        personal_data_enabled = excluded.personal_data_enabled
    `;
  });
}

export type ConnectionRow = {
  id: string;
  status: string;
  revoked_reason: string | null;
  scope: string;
  tenant_id: string | null;
  user_id: string;
  client_id: string;
  app_name: string;
  app_origin: string;
  write_enabled: boolean;
  delete_enabled: boolean;
  sets: string[];
  terms_version: string;
  last_used_at: Date | null;
};

/** Escopo que atravessa organizações, para conferir e preparar o banco. */
export const asOwner = <T>(owner: postgres.Sql, run: (tx: postgres.TransactionSql) => Promise<T>) =>
  owner.begin(async (tx) => {
    await tx`select set_config('app.bypass_tenant', 'on', true)`;
    return run(tx);
  }) as Promise<T>;

export const connectionsOf = (owner: postgres.Sql, userId: string) =>
  asOwner(owner, async (tx) => [
    ...(await tx<ConnectionRow[]>`
      select * from mcp_connection where user_id = ${userId} order by created_at
    `),
  ]);

export async function connectionById(owner: postgres.Sql, id: string) {
  const [row] = await asOwner(owner, async (tx) => [
    ...(await tx<ConnectionRow[]>`select * from mcp_connection where id = ${id}`),
  ]);
  return row;
}

/** Concessões que sobraram da conexão nas tabelas do provedor. */
export async function grantsOf(owner: postgres.Sql, connectionId: string) {
  const [row] = await owner<{ refresh: number; consent: number }[]>`
    select
      (select count(*)::int from oauth_refresh_token where reference_id = ${connectionId}) as refresh,
      (select count(*)::int from oauth_consent where reference_id = ${connectionId}) as consent
  `;
  return row;
}

export type World = { person: TestUser; tenant: { id: string; slug: string } };

/** Um owner com organização e o recurso ligado, sem escrita nem áreas. */
export async function assistantWorld(owner: postgres.Sql, name?: string): Promise<World> {
  const person = await createUser(owner);
  const tenant = await createTenant(person, name);
  await enableAssistants(owner, tenant.id);
  return { person, tenant };
}

export async function memberOf(owner: postgres.Sql, tenantId: string, role = "member") {
  const person = await createUser(owner);
  const memberId = await addMember(owner, tenantId, person, role);
  return { person, memberId };
}

/** Telefone só desta pessoa, sem confirmação, liberado pelo owner desta organização (e de nenhuma outra). */
export async function vouchPhone(owner: postgres.Sql, userId: string, tenantId: string) {
  const { phone, phoneNormalized, phoneKey } = phoneValues(uniquePhone());
  await asOwner(owner, async (tx) => {
    await tx`
      update "user" set phone = ${phone}, phone_normalized = ${phoneNormalized},
        phone_key = ${phoneKey}, phone_verified_at = null, phone_verified_via = null
      where id = ${userId}
    `;
    await tx`delete from phone_tenant_vouch where user_id = ${userId}`;
    await tx`
      insert into phone_tenant_vouch (user_id, tenant_id, phone_key)
      values (${userId}, ${tenantId}, ${phoneKey})
    `;
  });
}

/** Só os aplicativos inventados pelo teste: os da lista podem ser de quem desenvolve neste banco. */
export async function dropClients(owner: postgres.Sql, clientIds: string[]) {
  if (clientIds.length > 0) await owner`delete from oauth_client where client_id in ${owner(clientIds)}`;
}
