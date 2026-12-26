/**
 * As listas fechadas do núcleo de ferramentas. Módulo folha, sem alias `@/`: o schema de `tool_call`
 * (`src/db/schema/tools.ts`) tira daqui os `CHECK`, e o Drizzle Kit o carrega sem o alias.
 */

/** Conjunto novo: uma linha aqui e, se uma conexão MCP o usa, em `mcpTenantToolSets` (com migration). */
export const TOOL_SETS = [
  "basico",
  "clientes",
  "atendimento",
  "organizacao",
  "conhecimento",
  "plataforma",
  "portal",
] as const;
export type ToolSet = (typeof TOOL_SETS)[number];

/** Áreas com dado pessoal de terceiros: em toda origem, pedem o interruptor próprio do owner. */
export const PERSONAL_DATA_SETS: readonly ToolSet[] = [
  "clientes",
  "atendimento",
  // O que a organização enviou é texto livre e pode citar gente.
  "conhecimento",
];

export const TOOL_CATEGORIES = ["read", "write", "configure", "delete"] as const;
export type ToolCategory = (typeof TOOL_CATEGORIES)[number];

export const TOOL_SCOPES = ["tenant", "platform", "portal"] as const;
export type ToolScope = (typeof TOOL_SCOPES)[number];

/** A mesma lista de `PrincipalVia` (`src/lib/auth/principal.ts`). */
export const TOOL_ORIGINS = ["mcp", "assistant", "agent"] as const;
export type ToolOrigin = (typeof TOOL_ORIGINS)[number];

export const TOOL_OUTCOMES = ["ok", "refused", "error", "simulated"] as const;
export type ToolOutcome = (typeof TOOL_OUTCOMES)[number];

/**
 * O caminho de uma confirmação. `executing` vencido é "desfecho desconhecido": a escrita pode ter saído.
 * `refused` e `expired` são da confirmação por clique (o chat, fase AC4).
 */
export const TOOL_CONFIRMATION_STATUSES = [
  "pending",
  "executing",
  "executed",
  "failed",
  "refused",
  "expired",
] as const;
export type ToolConfirmationStatus = (typeof TOOL_CONFIRMATION_STATUSES)[number];

/** O caminho de um pedido de exclusão. `expired` é o que foi substituído ou cujo registro mudou. */
export const TOOL_APPROVAL_STATUSES = TOOL_CONFIRMATION_STATUSES;
export type ToolApprovalStatus = (typeof TOOL_APPROVAL_STATUSES)[number];

export type ToolLock = "write" | "configure" | "delete";

/** A trava que cada categoria exige aberta. Consultar não tem trava. */
export const LOCK_OF: Record<ToolCategory, ToolLock | null> = {
  read: null,
  write: "write",
  configure: "configure",
  delete: "delete",
};

/** O único escopo em que cada conjunto existe. */
export const scopeOfSet = (set: ToolSet): ToolScope =>
  set === "plataforma" ? "platform" : set === "portal" ? "portal" : "tenant";
