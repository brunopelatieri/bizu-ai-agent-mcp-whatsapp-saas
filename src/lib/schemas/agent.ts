import { z } from "zod";
import {
  AGENT_LIMITS,
  type AgentAudience,
  agentAudiences,
  agentReasoningLevels,
  type AgentStatus,
  agentSubjects,
  type AgentSurface,
  agentSurfaces,
} from "@/lib/agents/limits";
import type { ToolCategory } from "@/lib/agents/tool-catalog";
import type { AgentIssue } from "@/lib/agents/validate";
import { confirmIdentitySchema } from "@/lib/schemas/lgpd";

/**
 * Contratos de `/api/agents/*` e o formato da definição de um agente, compartilhados entre a API e
 * as telas. Aqui só o formato e o tamanho; as regras que dependem do banco, do catálogo ou do
 * ambiente ficam em `src/lib/agents/validate.ts`.
 */

const toolSetId = z.string().regex(/^[a-z][a-z0-9_]{1,40}$/, "Conjunto inválido.");
const toolName = z.string().regex(/^[a-z][a-z0-9_]{2,63}$/, "Ferramenta inválida.");

const unique = <T>(items: T[]) => new Set(items).size === items.length;

const uniqueList = <T extends z.ZodType>(item: T, max: number) =>
  z.array(item).max(max).refine(unique, "Há itens repetidos.");

/** Host em ASCII, sem esquema, caminho, porta nem IP (A42). */
const HOST = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$/;

export const allowedHostSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(HOST, "Informe só o endereço, sem https://, caminho ou porta.");

const EMAIL = /^[\w.+-]{1,64}@[a-z0-9-]{1,63}(?:\.[a-z0-9-]{1,63}){1,8}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Um contato no formato em que a trava de saída o compara: e-mail e chave aleatória em minúsculas,
 * telefone, CPF e CNPJ só com os dígitos. `null`: não é nada disso.
 */
export function normalizeContact(value: string): string | null {
  const text = value.trim().toLowerCase();

  if (text.includes("@")) return EMAIL.test(text) ? text : null;
  if (UUID.test(text)) return text;
  if (!/^\+?[\d\s()./-]+$/.test(text)) return null;

  const digits = text.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 14 ? digits : null;
}

export const allowedContactSchema = z
  .string()
  .max(120)
  .transform((value, ctx) => {
    const normalized = normalizeContact(value);
    if (normalized) return normalized;

    ctx.addIssue({
      code: "custom",
      message: "Informe um telefone, e-mail, CPF, CNPJ ou chave Pix aleatória.",
    });
    return z.NEVER;
  });

export const agentReplySchema = z.strictObject({
  /** Obrigatória na publicação; no rascunho pode faltar. */
  disclosure: z.string().trim().max(AGENT_LIMITS.disclosure),
  allowedLinkHosts: z.array(allowedHostSchema).max(AGENT_LIMITS.allowedLinkHosts),
  allowedContacts: z.array(allowedContactSchema).max(AGENT_LIMITS.allowedContacts),
  maxChars: z.number().int().min(1).max(AGENT_LIMITS.replyMaxChars),
  handoffMessage: z.string().trim().max(AGENT_LIMITS.handoffMessage).nullable(),
});

export const agentSubagentSchema = z.strictObject({
  agentId: z.uuid(),
  alias: z
    .string()
    .regex(
      new RegExp(`^[a-z][a-z0-9_]{0,${AGENT_LIMITS.alias - 1}}$`),
      "O apelido usa letras minúsculas, números e sublinhado, começando por letra.",
    ),
  description: z.string().trim().max(AGENT_LIMITS.subagentDescription),
});

export const agentDefinitionSchema = z.strictObject({
  instructions: z.string().max(AGENT_LIMITS.instructions),
  /** `provedor:id` do catálogo; `null` é o padrão da organização. */
  model: z
    .string()
    .max(200)
    .regex(/^[a-z0-9_-]+:\S+$/, "Modelo inválido.")
    .nullable(),
  params: z.strictObject({
    temperature: z.number().min(0).max(1).optional(),
    maxOutputTokens: z.number().int().min(1).max(200_000).optional(),
    reasoning: z.enum(agentReasoningLevels).optional(),
  }),
  toolSets: uniqueList(toolSetId, AGENT_LIMITS.toolSets),
  tools: uniqueList(toolName, AGENT_LIMITS.tools),
  excludeTools: uniqueList(toolName, AGENT_LIMITS.tools),
  knowledgeBaseIds: uniqueList(z.uuid(), AGENT_LIMITS.knowledgeBases),
  subagents: z
    .array(agentSubagentSchema)
    .max(AGENT_LIMITS.subagents)
    .refine((items) => unique(items.map(({ alias }) => alias)), "Há apelidos repetidos."),
  limits: z.strictObject({
    maxSteps: z.number().int().min(1).max(50),
    budgetMicroUsd: z.number().int().positive().max(1_000_000_000).nullable(),
    timeoutS: z.number().int().positive().max(3600).nullable(),
  }),
  surfaces: uniqueList(z.enum(agentSurfaces), agentSurfaces.length),
  audience: z.enum(agentAudiences),
  subject: z.enum(agentSubjects).nullable(),
  input: z
    .strictObject({
      label: z.string().trim().min(1).max(AGENT_LIMITS.inputLabel),
      placeholder: z.string().trim().max(AGENT_LIMITS.inputPlaceholder).optional(),
    })
    .nullable(),
  /** Só com `audience = external`. */
  reply: agentReplySchema.nullable(),
});

export type AgentDefinition = z.infer<typeof agentDefinitionSchema>;

const agentName = z.string().trim().min(1, "Informe o nome.").max(AGENT_LIMITS.name);
const agentDescription = z.string().trim().max(AGENT_LIMITS.description);
export const agentSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(AGENT_LIMITS.slug)
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use letras minúsculas, números e hífen.");

export const createAgentSchema = z.strictObject({
  name: agentName,
  description: agentDescription.default(""),
  slug: agentSlugSchema.optional(),
});

export const updateAgentSchema = z
  .strictObject({
    name: agentName.optional(),
    description: agentDescription.optional(),
    slug: agentSlugSchema.optional(),
  })
  .refine((value) => Object.keys(value).length > 0, "Nada para alterar.");

export const saveAgentDraftSchema = z.strictObject({
  definition: agentDefinitionSchema,
  /** A data do rascunho que a pessoa abriu: outra gravação no meio responde 409. */
  draftUpdatedAt: z.iso.datetime({ offset: true }),
});

export const publishAgentSchema = z.strictObject({
  /** O retrato que a pessoa viu na prévia: se o rascunho mudou, responde 409. */
  definitionHash: z.string().regex(/^[0-9a-f]{64}$/),
  changeNote: z.string().trim().max(AGENT_LIMITS.changeNote).optional(),
});

export const agentReachQuerySchema = z.strictObject({ versionId: z.uuid().optional() });

export const updateAgentSettingsSchema = z
  .strictObject({
    enabled: z.boolean().optional(),
    toolSets: uniqueList(toolSetId, AGENT_LIMITS.toolSets).optional(),
    writeEnabled: z.boolean().optional(),
    deleteEnabled: z.boolean().optional(),
    personalDataEnabled: z.boolean().optional(),
    automationEnabled: z.boolean().optional(),
    autoReplyEnabled: z.boolean().optional(),
    monthlyBudgetMicroUsd: z.number().int().min(0).max(1_000_000_000_000).nullable().optional(),
    /** A versão do termo que o owner leu e aceita. */
    acceptTermsVersion: z.string().max(40).optional(),
    identity: confirmIdentitySchema.optional(),
  })
  .refine(
    ({ identity: _identity, ...value }) => Object.keys(value).length > 0,
    "Nada para alterar.",
  );

export type CreateAgentInput = z.infer<typeof createAgentSchema>;
export type UpdateAgentInput = z.infer<typeof updateAgentSchema>;
export type SaveAgentDraftInput = z.infer<typeof saveAgentDraftSchema>;
export type PublishAgentInput = z.infer<typeof publishAgentSchema>;
export type UpdateAgentSettingsInput = z.infer<typeof updateAgentSettingsSchema>;

/** O teto da organização, como a tela o lê. */
export type AgentSettings = {
  enabled: boolean;
  toolSets: string[];
  writeEnabled: boolean;
  deleteEnabled: boolean;
  personalDataEnabled: boolean;
  automationEnabled: boolean;
  autoReplyEnabled: boolean;
  /** Teto mensal de custo na chave da plataforma; `null` = sem teto próprio. */
  monthlyBudgetMicroUsd: number | null;
  /** Quem aceitou o termo só aparece para o proprietário. */
  terms: { version: string; acceptedAt: string; acceptedBy: string | null } | null;
};

/* Respostas das rotas do cadastro (`src/api/agents.ts`). Datas em ISO 8601. */

export type AgentListItem = {
  id: string;
  slug: string;
  name: string;
  description: string;
  status: AgentStatus;
  /** Número da versão ativa; `null` se nunca publicou. */
  activeVersion: number | null;
  /** Da versão ativa; sem versão, vazio e `null`. */
  surfaces: AgentSurface[];
  audience: AgentAudience | null;
  updatedAt: string;
};

export type AgentReachTool = {
  name: string;
  title: string;
  set: string;
  category: ToolCategory;
};

export type AgentVersionSummary = {
  id: string;
  number: number;
  active: boolean;
  changeNote: string | null;
  changedFields: string[];
  publishedAt: string;
  publishedBy: string | null;
};

export type AgentVersionDetail = AgentVersionSummary & {
  definition: AgentDefinition;
  definitionHash: string;
  reach: string[];
};

export type AgentDetail = {
  id: string;
  slug: string;
  name: string;
  description: string;
  status: AgentStatus;
  updatedAt: string;
  activeVersion: AgentVersionDetail | null;
  /** Só para quem tem `agent:manage`. */
  draft: {
    definition: AgentDefinition;
    updatedAt: string;
    updatedBy: string | null;
    baseVersion: number | null;
    hasChanges: boolean;
    issues: AgentIssue[];
  } | null;
};

export type AgentPublishPreview = {
  definitionHash: string;
  activeVersion: number | null;
  hasChanges: boolean;
  changedFields: string[];
  reach: AgentReachTool[];
  issues: AgentIssue[];
};

export type AgentOptions = {
  toolSets: Array<{
    id: string;
    label: string;
    personalData: boolean;
    /** O teto da organização deixa usar. */
    allowed: boolean;
    tools: Array<{ name: string; title: string; category: ToolCategory }>;
  }>;
  models: Array<{ ref: string; label: string; isDefault: boolean; reasoning: boolean }>;
  subagents: Array<{ id: string; name: string }>;
  /** Vazio com a base de conhecimento desligada. */
  knowledgeBases: Array<{ id: string; name: string; audience: AgentAudience }>;
  ceilings: {
    maxSteps: number;
    maxDepth: number;
    budgetMicroUsd: number;
    timeoutS: number;
    maxOutputTokens: number;
  };
};

export type AgentUsage = {
  /** `AAAA-MM`, em UTC. */
  period: string;
  agents: { used: number; limit: number };
  runs: { used: number; limit: number };
};

export type AgentSettingsView = {
  settings: AgentSettings;
  /** O termo vigente (um modelo): ligar os agentes pede o aceite desta versão. */
  terms: { version: string; title: string; paragraphs: string[] };
  toolSets: Array<{ id: string; label: string; personalData: boolean }>;
  features: { agents: boolean; automation: boolean; autoReply: boolean };
};

