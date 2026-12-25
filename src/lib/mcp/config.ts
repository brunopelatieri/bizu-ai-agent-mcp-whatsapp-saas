import { getEnv } from "@/lib/env";

/** Endereços, escopos e a lista fechada de aplicativos (`docs/context/tech/31-mcp.md`). */

export const appOrigin = () => new URL(getEnv().APP_URL).origin;
export const issuer = () => `${appOrigin()}/api/auth`;
export const resource = () => `${appOrigin()}/api/mcp`;

export const CONSENT_PAGE = "/autorizar-assistente";
export const MCP_SCOPES = ["mcp:read", "mcp:write", "mcp:delete", "offline_access"];

const originOf = (value: string) => {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
};

/** Endereço `https`, sem credencial embutida, cuja origem está exatamente na lista. */
function httpsFrom(value: string, origins: readonly string[]) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);

  return (
    url.protocol === "https:" && !url.username && !url.password && origins.includes(url.origin)
  );
}

/** `client_id` por documento (CIMD). É conferido antes de qualquer busca externa. */
export const allowedClient = (clientId: string) =>
  httpsFrom(clientId, getEnv().MCP_ALLOWED_CLIENTS);

export const isDocumentClient = (clientId: string) => /^https?:/i.test(clientId);

/** O nome é declarado pelo aplicativo: para mostrar, em uma linha, sem caractere de controle ou de direção. */
export const declaredName = (name: string | null | undefined) =>
  (name ?? "").replace(/[\p{C}\p{Z}]+/gu, " ").trim().slice(0, 80);

/** Registro dinâmico: só com origem de retorno declarada por quem publica. */
export const dcrEnabled = () => getEnv().MCP_DCR_ORIGINS.length > 0;
export const allowedDcrRedirect = (redirect: string) =>
  httpsFrom(redirect, getEnv().MCP_DCR_ORIGINS);

/** A origem que identifica o aplicativo: a do documento ou, no registro dinâmico, a do retorno. */
export const clientOrigin = (clientId: string, redirect: string) =>
  originOf(isDocumentClient(clientId) ? clientId : redirect);

/** O aplicativo de uma conexão já feita ainda está na lista? Tirá-lo dela vale na chamada seguinte. */
export const stillAllowed = ({ clientId, appOrigin: origin }: { clientId: string; appOrigin: string }) =>
  isDocumentClient(clientId)
    ? allowedClient(clientId)
    : getEnv().MCP_DCR_ORIGINS.includes(origin);

/** `Origin` em `/api/mcp`: servidores não mandam; se vier, é do app ou de um aplicativo da lista. */
export const allowedOrigin = (origin: string) =>
  origin === appOrigin() ||
  getEnv().MCP_ALLOWED_CLIENTS.includes(origin) ||
  getEnv().MCP_DCR_ORIGINS.includes(origin);
