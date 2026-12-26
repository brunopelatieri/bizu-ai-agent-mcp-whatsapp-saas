import { type AgentStatus, agentStatuses } from "@/lib/constants/agent-statuses";

/**
 * Listas e tetos fechados dos agentes, sem dependência de servidor: o schema do Drizzle, os
 * contratos Zod e a tela importam daqui. Importe por caminho relativo no schema, porque o Drizzle
 * Kit carrega `src/db/schema.ts` sem o alias `@/`. Os tetos que dependem de variável de ambiente
 * ficam em `getEnv()`.
 */

export { type AgentStatus, agentStatuses };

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

export { reasoningLevels as agentReasoningLevels, type ReasoningLevel as AgentReasoningLevel } from "@/lib/ai/constants";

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

/** Tetos fixos de uma execução (`spec-execucao.md`). Os que mudam por instalação são `AGENT_*` do ambiente. */
export const AGENT_RUN_LIMITS = {
  /** Execuções com pessoa na frente, ao mesmo tempo, somando todas as organizações dela. */
  interactivePerPerson: 2,
  interactivePerMinute: 10,
  toolCalls: 32,
  writes: 10,
  /** O que as ferramentas devolvem ao modelo, somado: tudo é reenviado a cada passo. */
  toolOutputBytes: 128 * 1024,
  /** A cópia guardada de argumentos e de resultado, em caracteres. */
  storedToolText: 4_000,
  /** A cópia guardada de um texto do modelo. */
  storedText: 32_000,
  input: 8_000,
  historyMessages: 20,
  historyText: 16_000,
} as const;

/** Exemplos aprovados nas instruções (`spec-ajuste.md`). O que não cabe fica de fora. */
export const AGENT_EXAMPLE_LIMITS = {
  inPrompt: 8,
  /** Entrada e resposta somadas, dos exemplos que entram. */
  promptChars: 6_000,
  /** Guardados por agente, em qualquer situação. */
  perAgent: 500,
  importLines: 200,
} as const;

/** Prefixo do nome da ferramenta que chama um sub-agente (`delegar_<alias>`). */
export const DELEGATE_PREFIX = "delegar_";
