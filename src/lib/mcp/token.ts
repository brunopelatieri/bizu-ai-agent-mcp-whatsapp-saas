import {
  createLocalJWKSet,
  decodeJwt,
  errors,
  type JSONWebKeySet,
  type JWTPayload,
  jwtVerify,
} from "jose";
import { getAuth } from "@/lib/auth/server";
import { issuer, resource } from "@/lib/mcp/config";
import type { TokenClaims, TokenTarget } from "@/lib/mcp/connections";

/** Verificação local do token de acesso: sem HTTP, com as chaves da própria instância. */

/** As chaves não puderam ser lidas: 503, nunca 401 (o aplicativo descartaria um token bom). */
export class KeysUnavailable extends Error {}

const FRESH_MS = 60_000;
/** Token com `kid` inventado não vira uma consulta ao banco por pedido. */
const RELOAD_MS = 10_000;

let cached: { keys: JSONWebKeySet; at: number } | undefined;

async function loadKeys(maxAge: number) {
  const age = cached ? Date.now() - cached.at : Number.POSITIVE_INFINITY;
  if (cached && age >= 0 && age < maxAge) return cached.keys;

  try {
    const api = getAuth().api as unknown as { getJwks(): Promise<JSONWebKeySet> };
    cached = { keys: await api.getJwks(), at: Date.now() };
    return cached.keys;
  } catch (cause) {
    throw new KeysUnavailable("Chaves indisponíveis.", { cause });
  }
}

const verify = (token: string, keys: JSONWebKeySet) =>
  jwtVerify(token, createLocalJWKSet(keys), {
    issuer: issuer(),
    audience: resource(),
    algorithms: ["EdDSA"],
    requiredClaims: ["sub", "azp", "conn", "exp"],
  });

/** Um token é de uma organização **ou** da plataforma. Os dois, nenhum ou outro valor: inválido. */
function targetOf({ tenant, scope_kind: kind }: JWTPayload): TokenTarget | null {
  if (kind === undefined) return typeof tenant === "string" ? { scope: "tenant", tenant } : null;
  return kind === "platform" && tenant === undefined ? { scope: "platform" } : null;
}

/** `null`: token inválido, sem dizer por quê. */
export async function verifyToken(token: string): Promise<TokenClaims | null> {
  try {
    const { payload } = await verify(token, await loadKeys(FRESH_MS)).catch(async (error) => {
      // Chave nova, criada depois da última leitura.
      if (!(error instanceof errors.JWKSNoMatchingKey)) throw error;
      return verify(token, await loadKeys(RELOAD_MS));
    });
    const { sub, azp, conn, exp, scope, cnf } = payload;
    const target = targetOf(payload);
    // `cnf`: preso a uma chave que `Bearer` não prova.
    if (cnf !== undefined || !sub || !exp || !target) return null;
    if (typeof azp !== "string" || typeof conn !== "string") return null;

    const scopes = typeof scope === "string" ? scope.split(" ") : [];
    return { sub, azp, conn, exp, scopes, ...target };
  } catch (error) {
    if (error instanceof KeysUnavailable) throw error;
    return null;
  }
}

/** A conexão de um token que a biblioteca **acabou** de emitir. Nunca use em token recebido. */
export function issuedConnection(accessToken: unknown) {
  try {
    const { conn } = decodeJwt(String(accessToken));
    return typeof conn === "string" ? conn : null;
  } catch {
    return null;
  }
}
