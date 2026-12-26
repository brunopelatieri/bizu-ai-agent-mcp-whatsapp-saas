import type { Hono } from "hono";
import type { AiChatInfo, AuthUser } from "@/lib/auth/types";

/**
 * Descoberta do módulo do assistente (`src/lib/ai-chat/`), com o mesmo `import.meta.glob` dos outros
 * registros. Sem a pasta, `null`: as rotas não existem e `/api/me` não traz `ai.chat`.
 */

export type MeContext = {
  tenantId: string;
  permissions: string[];
  impersonating: boolean;
};

export type AiChatModule = {
  /** Montadas depois do `csrfGuard`. */
  appRoutes: Hono;
  /** As do cliente. Montadas antes de `portalRoutes`, cujo limite de corpo é menor que o do chat. */
  portalRoutes: Hono;
  /** O que `/api/me` publica para a tela decidir se mostra o botão. */
  meInfo(context: MeContext): Promise<AiChatInfo>;
  /** O mesmo, para o assistente da administração. */
  adminInfo(user: AuthUser): Promise<AiChatInfo>;
  /** O que `/api/portal/me` publica para o menu do cliente. */
  portalInfo(tenantId: string): Promise<{ enabled: boolean }>;
};

type ModuleFile = { default: AiChatModule };

function discover(): AiChatModule | null {
  try {
    const files = import.meta.glob<ModuleFile>("../lib/ai-chat/index.ts", { eager: true });
    return Object.values(files)[0]?.default ?? null;
  } catch {
    // `tsx` não tem `import.meta.glob`: script nenhum usa as rotas.
    return null;
  }
}

export const aiChatModule = discover();
