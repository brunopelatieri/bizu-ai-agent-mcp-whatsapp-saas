/**
 * Listas fechadas da camada de modelo, sem dependência de servidor: o schema do Drizzle, os
 * contratos Zod e a tela importam daqui. Importe por caminho relativo no schema, porque o Drizzle
 * Kit carrega `src/db/schema.ts` sem o alias `@/`.
 */

/** `embedding` é modelo de vetores: só `embedModel` o usa, e ele nunca é padrão nem reserva. */
export const aiModelKinds = ["chat", "embedding"] as const;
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

/** `agent`: execução de agente; `playground`: o teste dele; `eval`: avaliação em lote. */
export const aiPurposes = ["chat", "embedding", "agent", "playground", "eval"] as const;
export type AiPurpose = (typeof aiPurposes)[number];

/** Os que contam no teto mensal da organização com agentes. */
export const agentPurposes = ["agent", "playground", "eval"] as const satisfies readonly AiPurpose[];
export const isAgentPurpose = (purpose: AiPurpose) =>
  (agentPurposes as readonly AiPurpose[]).includes(purpose);

/** Esforço de raciocínio que quem chama pode pedir. Sem pedido, a casa usa `low`. */
export const reasoningLevels = ["off", "low", "medium", "high"] as const;
export type ReasoningLevel = (typeof reasoningLevels)[number];

/** `job`: chamada sem tela, como os vetores de um documento em preparação. */
export const aiSurfaces = ["app", "admin", "portal", "job"] as const;
export type AiSurface = (typeof aiSurfaces)[number];

/** `message` consome a cota do plano; `continue` é a continuação depois de um clique. */
export const aiUsageKinds = ["message", "continue"] as const;
export type AiUsageKind = (typeof aiUsageKinds)[number];

/** De quem é a chave que pagou o turno. */
export const aiKeyOrigins = ["platform", "tenant"] as const;
export type AiKeyOrigin = (typeof aiKeyOrigins)[number];

/** Chave própria da organização. `invalid`: o provedor a recusou, e ela não roda até o owner trocar. */
export const aiProviderKeyStatuses = ["active", "invalid"] as const;
export type AiProviderKeyStatus = (typeof aiProviderKeyStatuses)[number];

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
/**
 * Dimensão única dos vetores gravados (A24): cabe em qualquer índice futuro sem trocar a coluna.
 * Mora aqui, e não no módulo da base, porque o schema e a tela do catálogo a leem.
 */
export const KNOWLEDGE_DIMENSIONS = 1536;
