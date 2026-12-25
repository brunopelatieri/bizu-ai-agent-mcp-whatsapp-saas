import { type McpTenantToolSet, mcpTenantToolSets } from "@/db/schema/mcp";
import { getEnv } from "@/lib/env";

/** Áreas com dado pessoal de terceiros: pedem o interruptor próprio do owner. */
export const PERSONAL_DATA_SETS: readonly McpTenantToolSet[] = [
  "clientes",
  "atendimento",
  // O que a organização enviou é texto livre e pode citar gente.
  "conhecimento",
];

type Access = { writeEnabled: boolean; deleteEnabled: boolean; sets: string[] };
type Ceiling = Access & { personalDataEnabled: boolean };

/** A área de um módulo opcional só existe com ele ligado no servidor. */
const moduleOn = (set: McpTenantToolSet) =>
  set !== "conhecimento" || getEnv().KNOWLEDGE_ENABLED;

/** As áreas que este servidor oferece. */
export const availableSets = () => mcpTenantToolSets.filter(moduleOn);

/** As áreas que o teto deixa marcar. */
export const allowedSets = (ceiling: Ceiling) =>
  (ceiling.sets as McpTenantToolSet[]).filter(
    (set) => moduleOn(set) && (ceiling.personalDataEnabled || !PERSONAL_DATA_SETS.includes(set)),
  );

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
