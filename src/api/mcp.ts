import type { Hono } from "hono";

/**
 * Descoberta das rotas do módulo MCP (`src/lib/mcp/index.ts`), com o mesmo `import.meta.glob` dos outros
 * registros. Sem a pasta, `null`: as rotas não existem. Com ela e `MCP_ENABLED` desligado, respondem 404.
 */
export type McpModule = {
  /** Montadas **antes** do `csrfGuard`: `/api/mcp`, metadados e as rotas do provedor. Sem cookie. */
  publicRoutes: Hono;
  /** Montadas depois do `csrfGuard`, com sessão. */
  appRoutes: Hono;
};

type ModuleFile = { default: McpModule };

function discover(): McpModule | null {
  try {
    const files = import.meta.glob<ModuleFile>("../lib/mcp/index.ts", { eager: true });
    return Object.values(files)[0]?.default ?? null;
  } catch {
    return null;
  }
}

export const mcpModule = discover();
