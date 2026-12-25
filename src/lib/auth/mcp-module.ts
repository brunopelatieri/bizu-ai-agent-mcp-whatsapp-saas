import type { BetterAuthPlugin } from "better-auth";
import { getEnv } from "@/lib/env";

/**
 * A metade do módulo MCP que o Better Auth usa: os plugins do provedor OAuth (`src/lib/mcp/auth.ts`).
 * As rotas são descobertas à parte, em `src/api/mcp.ts`: elas importam as guardas, que importam a
 * instância `auth`, e juntas fechariam um ciclo de importação.
 */
export type McpAuthModule = { authPlugins(): BetterAuthPlugin[] };

type ModuleFile = { default: McpAuthModule };

function discover(): McpAuthModule | null {
  try {
    const files = import.meta.glob<ModuleFile>("../mcp/auth.ts", { eager: true });
    return Object.values(files)[0]?.default ?? null;
  } catch {
    // `tsx` (seed, scripts) não tem `import.meta.glob` nem atende pedido de aplicativo.
    return null;
  }
}

const mcpAuthModule = discover();

/** Vazio com `MCP_ENABLED` desligado ou sem a pasta: nenhuma rota do provedor existe. */
export const mcpAuthPlugins = (): BetterAuthPlugin[] =>
  getEnv().MCP_ENABLED ? (mcpAuthModule?.authPlugins() ?? []) : [];
