import { createMiddleware } from "hono/factory";
import { ASSISTANT_NOT_ALLOWED, currentPrincipal } from "@/lib/auth/principal";
import { getEnv } from "@/lib/env";

/** Guardas das rotas de `/api/**` do módulo. */

export const whenEnabled = createMiddleware(async (c, next) =>
  getEnv().MCP_ENABLED ? next() : c.json({ error: "Não encontrado." }, 404),
);

export const noStore = createMiddleware(async (c, next) => {
  c.header("Cache-Control", "no-store");
  await next();
});

/** Assistente nenhum autoriza, lista ou revoga conexões, nem as da pessoa em nome de quem age. */
export const refusePrincipal = createMiddleware(async (c, next) =>
  currentPrincipal() ? c.json(ASSISTANT_NOT_ALLOWED, 403) : next(),
);
