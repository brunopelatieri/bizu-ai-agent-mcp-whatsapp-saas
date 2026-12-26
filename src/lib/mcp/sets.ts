import { mcpTenantToolSets } from "@/db/schema/mcp";
import { getEnv } from "@/lib/env";
import { offeredSets, setsInCeiling } from "@/lib/tools/ceiling";

type Access = { writeEnabled: boolean; deleteEnabled: boolean; sets: string[] };
type Ceiling = Access & { personalDataEnabled: boolean };

/** As áreas que este servidor oferece. */
export const availableSets = () =>
  offeredSets(mcpTenantToolSets, { conhecimento: getEnv().KNOWLEDGE_ENABLED });

/** As áreas que o teto deixa marcar. A regra é do núcleo (`src/lib/tools/ceiling.ts`). */
export const allowedSets = (ceiling: Ceiling) => setsInCeiling(availableSets(), ceiling);

/** O pedido cabe no teto da organização? Acima dele é recusado, nunca aparado. */
export const withinCeiling = (asked: Access, ceiling: Ceiling) =>
  (!asked.writeEnabled || ceiling.writeEnabled) &&
  (!asked.deleteEnabled || ceiling.deleteEnabled) &&
  asked.sets.every((set) => (allowedSets(ceiling) as string[]).includes(set));

/** O que vale agora: a interseção da conexão, do teto da organização e do escopo do token. */
export const effectiveAccess = (
  connection: Access,
  ceiling: Ceiling,
  scopes: readonly string[],
) => ({
  canWrite: connection.writeEnabled && ceiling.writeEnabled && scopes.includes("mcp:write"),
  canRequestDelete:
    connection.deleteEnabled && ceiling.deleteEnabled && scopes.includes("mcp:delete"),
  sets: ["basico" as const, ...allowedSets(ceiling).filter((set) => connection.sets.includes(set))],
});
