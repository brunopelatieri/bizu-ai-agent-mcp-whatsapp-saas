/**
 * Listas fechadas da camada de modelo, sem dependência de servidor: o schema do Drizzle, os
 * contratos Zod e a tela importam daqui. Importe por caminho relativo no schema, porque o Drizzle
 * Kit carrega `src/db/schema.ts` sem o alias `@/`.
 */

/** `embedding` entra na fase KB1 da spec dos agentes, com a coluna `dimensions`. */
export const aiModelKinds = ["chat"] as const;
export type AiModelKind = (typeof aiModelKinds)[number];

export const aiCapabilities = ["tools", "image", "pdf", "reasoning", "prompt_cache"] as const;
export type AiCapability = (typeof aiCapabilities)[number];

export const AI_CAPABILITY_LABELS: Record<AiCapability, string> = {
  tools: "Ferramentas",
  image: "Imagem",
  pdf: "PDF",
  reasoning: "Raciocínio",
  prompt_cache: "Cache de prompt",
};

/** `agent`, `playground`, `eval` e `embedding` entram com a spec dos agentes (AG2 e KB1). */
export const aiPurposes = ["chat"] as const;
export type AiPurpose = (typeof aiPurposes)[number];

export const aiSurfaces = ["app", "admin", "portal"] as const;
export type AiSurface = (typeof aiSurfaces)[number];

/** `message` consome a cota do plano; `continue` é a continuação depois de um clique. */
export const aiUsageKinds = ["message", "continue"] as const;
export type AiUsageKind = (typeof aiUsageKinds)[number];

/** De quem é a chave que pagou o turno. */
export const aiKeyOrigins = ["platform", "tenant"] as const;
export type AiKeyOrigin = (typeof aiKeyOrigins)[number];

export const aiCostSources = ["provider", "estimated"] as const;
export type AiCostSource = (typeof aiCostSources)[number];

export const aiOutcomes = ["running", "ok", "stopped", "error", "timeout"] as const;
export type AiOutcome = (typeof aiOutcomes)[number];

/** De quem é a conversa: equipe de uma organização, administração da plataforma ou cliente do portal. */
export const aiThreadScopes = ["tenant", "platform", "portal"] as const;
export type AiThreadScope = (typeof aiThreadScopes)[number];

export const aiThreadStatuses = ["active", "archived"] as const;
export type AiThreadStatus = (typeof aiThreadStatuses)[number];

export const aiMessageRoles = ["user", "assistant"] as const;
export type AiMessageRole = (typeof aiMessageRoles)[number];

export const aiMessageStatuses = ["complete", "streaming", "stopped", "error"] as const;
export type AiMessageStatus = (typeof aiMessageStatuses)[number];
