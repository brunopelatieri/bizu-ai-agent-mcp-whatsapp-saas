import type { AgentDefinition } from "@/lib/schemas/agent";

/** Nome de cada campo da definição, para o resumo da publicação e a comparação de versões. */
export const AGENT_FIELD_LABELS: Record<keyof AgentDefinition, string> = {
  instructions: "Instruções",
  model: "Modelo",
  params: "Parâmetros do modelo",
  toolSets: "Conjuntos de ferramentas",
  tools: "Ferramentas avulsas",
  excludeTools: "Ferramentas retiradas",
  knowledgeBaseIds: "Bases de conhecimento",
  subagents: "Sub-agentes",
  limits: "Limites",
  surfaces: "Onde roda",
  audience: "Com quem fala",
  subject: "Registro de contexto",
  input: "Pedido do botão",
  reply: "Resposta a clientes",
};

export const SELECT_CLASS =
  "h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm disabled:opacity-50";
