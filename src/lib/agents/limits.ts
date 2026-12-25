/**
 * Listas e tetos fechados dos agentes, sem dependência de servidor: o schema do Drizzle, os
 * contratos Zod e a tela importam daqui. Importe por caminho relativo no schema, porque o Drizzle
 * Kit carrega `src/db/schema.ts` sem o alias `@/`. Os tetos que dependem de variável de ambiente
 * ficam em `getEnv()`.
 */

export const agentStatuses = ["draft", "published", "archived"] as const;
export type AgentStatus = (typeof agentStatuses)[number];

export const AGENT_STATUS_LABELS: Record<AgentStatus, string> = {
  draft: "Rascunho",
  published: "Publicado",
  archived: "Arquivado",
};

export const agentSurfaces = ["chat", "action", "trigger"] as const;
export type AgentSurface = (typeof agentSurfaces)[number];

export const AGENT_SURFACE_LABELS: Record<AgentSurface, string> = {
  chat: "Conversa do assistente",
  action: "Botão no produto",
  trigger: "Gatilho (horário ou evento)",
};

export const agentAudiences = ["internal", "external"] as const;
export type AgentAudience = (typeof agentAudiences)[number];

export const agentSubjects = ["customer", "conversation"] as const;
export type AgentSubject = (typeof agentSubjects)[number];

export const agentReasoningLevels = ["off", "low", "medium", "high"] as const;
export type AgentReasoningLevel = (typeof agentReasoningLevels)[number];

export const AGENT_LIMITS = {
  name: 80,
  description: 300,
  slug: 60,
  instructions: 16_000,
  changeNote: 300,
  subagents: 8,
  alias: 40,
  subagentDescription: 300,
  knowledgeBases: 5,
  toolSets: 16,
  tools: 100,
  inputLabel: 80,
  inputPlaceholder: 160,
  disclosure: 200,
  allowedLinkHosts: 20,
  allowedContacts: 20,
  replyMaxChars: 1_000,
  handoffMessage: 300,
} as const;

/** Prefixo do nome da ferramenta que chama um sub-agente (`delegar_<alias>`). */
export const DELEGATE_PREFIX = "delegar_";
