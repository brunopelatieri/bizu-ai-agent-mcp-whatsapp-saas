import type { BetterAuthPlugin } from "better-auth";

/**
 * Lista positiva das rotas do provedor OAuth (`docs/specs/mcp/spec-seguranca.md`). Só isto responde por
 * HTTP. O que uma versão nova da biblioteca trouxer nasce fechado, sem ninguém precisar lembrar.
 */
export const OPEN_PROVIDER_ROUTES: ReadonlySet<string> = new Set([
  "/jwks",
  "/oauth2/authorize",
  "/oauth2/token",
  "/oauth2/revoke",
  "/.well-known/oauth-authorization-server",
]);

/** Só a rota do botão os chama, em processo, dentro de `acceptance`. */
export const ACCEPTANCE_ROUTES: ReadonlySet<string> = new Set([
  "/oauth2/continue",
  "/oauth2/consent",
]);

/** Só com `MCP_DCR_ORIGINS`, e depois da conferência da rota do Bizu. */
export const REGISTER_ROUTE = "/oauth2/register";

export const pluginPaths = (plugins: readonly BetterAuthPlugin[]) =>
  new Set(
    plugins.flatMap(({ endpoints }) =>
      Object.values(endpoints ?? {}).flatMap(({ path }) => (path ? [path] : [])),
    ),
  );
