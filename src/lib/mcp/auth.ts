import { AsyncLocalStorage } from "node:async_hooks";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "@better-auth/cimd/node";
import { mcp } from "@better-auth/mcp";
import type { BetterAuthPlugin } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { jwt } from "better-auth/plugins";
import type { McpAuthModule } from "@/lib/auth/mcp-module";
import { allowedClient, CONSENT_PAGE, dcrEnabled, MCP_SCOPES, resource } from "@/lib/mcp/config";
import { connectionClaims } from "@/lib/mcp/connections";
import {
  ACCEPTANCE_ROUTES,
  OPEN_PROVIDER_ROUTES,
  pluginPaths,
  REGISTER_ROUTE,
} from "@/lib/mcp/provider-routes";

/**
 * O provedor OAuth da instância `auth` (nunca da `portalAuth`), descoberto por
 * `src/lib/auth/mcp-module.ts`. Não importe daqui as guardas nem `auth/server`: fecharia um ciclo.
 */

/**
 * O clique no botão. Só existe dentro do `POST /api/me/assistants/authorization`, e é o que concede:
 * nenhum `GET` produz código. `connectionId` ausente: a pessoa recusou.
 */
export const acceptance = new AsyncLocalStorage<{ connectionId?: string }>();

type Transport = typeof fetchClientMetadataResource;
let transport: Transport = fetchClientMetadataResource;

/** Só para testes: documentos dos aplicativos sem rede. */
export function setClientTransportForTests(fake: Transport | undefined) {
  transport = fake ?? fetchClientMetadataResource;
}

/**
 * Responde 404 ao que não está na lista de abertas, também quando a chamada vem de dentro do processo.
 * Vem antes dos plugins do provedor: os ganchos deles reagem ao corpo do pedido.
 */
function guard(provider: readonly BetterAuthPlugin[]): BetterAuthPlugin {
  const own = pluginPaths(provider);
  // Pelo prefixo também: em rota com parâmetro (`/resources/:identifier`), o caminho não é o declarado.
  const closed = (path: string) =>
    !OPEN_PROVIDER_ROUTES.has(path) && (own.has(path) || /^\/(admin\/)?oauth2\//.test(path));

  return {
    id: "bizu-mcp-guard",
    hooks: {
      before: [
        {
          matcher: ({ path }) => path !== undefined && closed(path),
          handler: createAuthMiddleware(async ({ path }) => {
            if (ACCEPTANCE_ROUTES.has(path) && acceptance.getStore()) return;
            if (path === REGISTER_ROUTE && dcrEnabled()) return;
            throw new APIError("NOT_FOUND");
          }),
        },
      ],
    },
  };
}

function authPlugins(): BetterAuthPlugin[] {
  const dcr = dcrEnabled();
  const provider = [
    jwt({ disableSettingJwtHeader: true }),
    mcp({
      loginPage: "/login",
      consentPage: CONSENT_PAGE,
      resource: resource(),
      scopes: MCP_SCOPES,
      accessTokenExpiresIn: 60 * 60,
      refreshTokenExpiresIn: 30 * 24 * 60 * 60,
      codeExpiresIn: 10 * 60,
      // Sem isto a biblioteca anuncia `client_credentials`.
      grantTypes: ["authorization_code", "refresh_token"],
      refreshTokenReuseInterval: 30,
      dpop: { signingAlgorithms: [] },
      // Por IP derrubaria todos juntos: os limites são os de `public-routes.ts`.
      rateLimit: { token: false, authorize: false, register: false, revoke: false },
      allowDynamicClientRegistration: dcr,
      allowUnauthenticatedClientRegistration: dcr,
      postLogin: {
        page: CONSENT_PAGE,
        // Todo `GET` passa pela tela, inclusive com consentimento antigo.
        shouldRedirect: () => !acceptance.getStore()?.connectionId,
        // A conexão, nunca a organização ativa da sessão: outra aba pode tê-la trocado.
        consentReferenceId: () => acceptance.getStore()?.connectionId,
      },
      customAccessTokenClaims: ({ referenceId }) => connectionClaims(referenceId),
      advertisedMetadata: { token_endpoint_auth_methods_supported: ["none", "private_key_jwt"] },
    }),
    cimd({
      fetchClientMetadataResource: ((...args: Parameters<Transport>) =>
        transport(...args)) as Transport,
      metadataProfile: "mcp-2026-07-28",
      isMetadataDocumentUrlAllowed: (url) => allowedClient(String(url)),
      // O padrão deixa `redirect_uris` solto: um documento permitido poderia mandar o código a outro site.
      originBoundFields: ["redirect_uris", "post_logout_redirect_uris", "client_uri"],
    }),
  ] as unknown as BetterAuthPlugin[];

  return [guard(provider), ...provider];
}

const module: McpAuthModule = { authPlugins };

export default module;
