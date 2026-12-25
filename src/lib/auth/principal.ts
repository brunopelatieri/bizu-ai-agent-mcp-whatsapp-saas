import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Quem age quando a API é chamada **em processo**, sem cookie: um assistente em nome de uma pessoa
 * (`docs/context/tech/31-mcp.md`, "O principal"). Módulo folha: não importa nada do app, porque as
 * guardas, o limite por cliente e a auditoria leem daqui.
 *
 * O principal só nasce em `runAs`. Nenhum cabeçalho, cookie ou parâmetro o cria, e token OAuth nunca
 * vira sessão. Só o despachante de ferramentas chama `runAs` (`src/lib/mcp/architecture.test.ts`).
 */

/** Por onde a pessoa age: conexão MCP, assistente de chat ou agente. */
export type PrincipalVia = "mcp" | "assistant" | "agent";

export type ToolPrincipal = {
  via: PrincipalVia;
  /** Conexão, conversa ou agente. */
  viaId: string;
  /** Chave dos limites: a conexão no MCP; no chat, `user:<userId>:<tenantId>`. */
  budgetKey: string;
  /** Nulo só em `scope: "portal"`. */
  userId: string | null;
  portal?: { portalUserId: string; customerId: string };
  scope: "tenant" | "platform" | "portal";
  /** Nulo só em `scope: "platform"`. */
  tenantId: string | null;
  /** Nome do aplicativo, declarado por ele: só para mostrar. */
  app?: string;
  /** Agentes. */
  dryRun?: true;
  unattended?: true;
  run?: {
    runId: string;
    rootRunId: string;
    knowledgeBaseIds: readonly string[];
    audience: "internal" | "external";
    subject?: { type: string; id: string };
  };
};

const store = new AsyncLocalStorage<ToolPrincipal>();

/** Roda `fn` em nome do principal. Tudo o que nasce dentro (inclusive promessa solta) o herda. */
export function runAs<T>(principal: ToolPrincipal, fn: () => T): T {
  return store.run(Object.freeze({ ...principal }), fn);
}

export const currentPrincipal = () => store.getStore();

/** Resposta única das guardas para o que assistente nenhum faz em nome de alguém. */
export const ASSISTANT_NOT_ALLOWED = {
  error: "Esta ação não fica disponível para assistentes.",
  code: "ASSISTANT_NOT_ALLOWED",
} as const;
