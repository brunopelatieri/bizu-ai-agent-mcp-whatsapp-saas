import { z } from "zod";
import type {
  AiMessageRole,
  AiMessageStatus,
  AiProviderKeyStatus,
  AiThreadStatus,
} from "@/lib/ai/constants";
import { confirmIdentitySchema } from "@/lib/schemas/lgpd";
import type { ToolOutcome, ToolSet } from "@/lib/tools/sets";

/**
 * Contratos de `/api/ai/*`, compartilhados com a tela. Corpo sempre estrito: `messages`, `system`,
 * `tools`, `model` ou qualquer outra chave vinda do navegador é 400 (C13).
 */

export const AI_THREAD_TITLE_MAX = 80;
export const AI_INSTRUCTIONS_MAX = 2_000;
export const AI_PORTAL_INSTRUCTIONS_MAX = 4_000;
export const AI_PORTAL_DAILY_MAX = 200;
export const AI_PORTAL_CAP_MAX = 1_000_000;

/** Anexos do chat (AC9): o que o servidor aceita e a tela oferece. */
export const AI_ATTACHMENT_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/pdf",
] as const;
export const AI_ATTACHMENTS_MAX = 4;

export type AiAttachmentType = (typeof AI_ATTACHMENT_TYPES)[number];

export const isAttachmentType = (mime: string): mime is AiAttachmentType =>
  (AI_ATTACHMENT_TYPES as readonly string[]).includes(mime);

/** A capacidade que o modelo precisa ter, no catálogo, para receber o tipo. */
export const attachmentCapability = (mime: string): "image" | "pdf" =>
  mime === "application/pdf" ? "pdf" : "image";

/** As áreas que o owner liga e desliga. A básica vale sempre, e a da plataforma nunca entra aqui. */
export const AI_TOOL_SETS = [
  "clientes",
  "atendimento",
  "organizacao",
  "conhecimento",
] as const satisfies readonly ToolSet[];
export type AiToolSet = (typeof AI_TOOL_SETS)[number];

export const AI_SET_LABELS: Record<AiToolSet, string> = {
  clientes: "Clientes",
  atendimento: "Atendimento",
  organizacao: "Organização",
  conhecimento: "Base de conhecimento",
};

/** O registro aberto na tela: só o tipo e o id. Nome ou texto do navegador é 400. */
export const AI_SCREEN_KINDS = ["customer", "conversation", "knowledge_base"] as const;
export type AiScreenKind = (typeof AI_SCREEN_KINDS)[number];
export const aiScreenSchema = z.strictObject({ kind: z.enum(AI_SCREEN_KINDS), id: z.uuid() });
export type AiScreen = z.infer<typeof aiScreenSchema>;

// O teto real é `AI_MAX_INPUT_CHARS`, conferido na rota.
const messageText = z
  .string()
  // O Postgres não guarda o caractere nulo.
  .transform((text) => text.replaceAll("\u0000", ""))
  .pipe(z.string().trim().min(1, "Escreva uma mensagem.").max(8_000, "Mensagem longa demais."));

const oneKind = ({ kind, message }: { kind: "message" | "continue"; message?: unknown }) =>
  (kind === "message") === (message !== undefined);

export const chatRequestSchema = z
  .strictObject({
    threadId: z.uuid(),
    kind: z.enum(["message", "continue"]),
    message: z
      .strictObject({
        text: messageText,
        /** Só o id: o servidor confere de quem é o arquivo e lê os bytes. */
        attachments: z
          .array(z.strictObject({ fileId: z.uuid() }))
          .max(AI_ATTACHMENTS_MAX, `Anexe até ${AI_ATTACHMENTS_MAX} arquivos.`)
          .refine((list) => new Set(list.map(({ fileId }) => fileId)).size === list.length, {
            message: "Pedido inválido.",
          })
          .optional(),
      })
      .optional(),
    /** O agente da conversa. Só no pedido que a cria; depois, 400. */
    agentId: z.uuid().optional(),
    screen: aiScreenSchema.optional(),
  })
  .refine(oneKind, { message: "Pedido inválido." });

/** `POST /api/admin/ai/chat`: sem anexo, agente nem contexto de tela. */
export const adminChatRequestSchema = z
  .strictObject({
    threadId: z.uuid(),
    kind: z.enum(["message", "continue"]),
    message: z.strictObject({ text: messageText }).optional(),
  })
  .refine(oneKind, { message: "Pedido inválido." });

/** `POST /api/portal/ai/chat`: só mensagem nova, em texto. */
export const portalChatRequestSchema = z.strictObject({
  threadId: z.uuid(),
  kind: z.literal("message"),
  message: z.strictObject({ text: messageText }),
});

/** O clique no cartão. O corpo é vazio: tudo o mais está gravado no servidor. */
export const confirmationParamSchema = z.object({ id: z.uuid(), confirmationId: z.uuid() });

export const attachmentParamSchema = z.object({ id: z.uuid(), fileId: z.uuid() });

export const aiNoticeSchema = z.strictObject({ version: z.string().min(1).max(32) });

export const aiThreadsQuerySchema = z.object({
  status: z.enum(["active", "archived"]).default("active"),
  q: z.string().trim().max(100).optional(),
  cursor: z.string().max(200).optional(),
});

/** `before`: o `seq` da mensagem mais antiga já carregada. */
export const aiThreadQuerySchema = z.object({
  before: z.coerce.number().int().min(1).optional(),
});

export const updateAiThreadSchema = z
  .strictObject({
    title: z
      .string()
      .trim()
      .min(1, "Informe o título.")
      .max(AI_THREAD_TITLE_MAX, `Use até ${AI_THREAD_TITLE_MAX} caracteres.`)
      .optional(),
    status: z.enum(["active", "archived"]).optional(),
    /** `null` volta ao padrão da organização. */
    modelId: z.uuid().nullable().optional(),
  })
  .refine((value) => Object.values(value).some((item) => item !== undefined), {
    message: "Nada para alterar.",
  });

/** O que `/app/configuracoes/ia` edita. Exclusão entra com a fase AC5: até lá, mandá-la é 400. */
export const aiSettingsFieldsSchema = z.strictObject({
  enabled: z.boolean(),
  modelChoiceEnabled: z.boolean(),
  defaultModelId: z.uuid().nullable(),
  instructions: z
    .string()
    .trim()
    .max(AI_INSTRUCTIONS_MAX, `Use até ${AI_INSTRUCTIONS_MAX} caracteres.`),
  /** Áreas ligadas, além da básica. */
  sets: z.array(z.enum(AI_TOOL_SETS)).refine((sets) => new Set(sets).size === sets.length, {
    message: "Área repetida.",
  }),
  /** Libera as áreas com dado pessoal de terceiros. Passar a ligado pede a senha. */
  personalDataEnabled: z.boolean(),
  /** Deixa o assistente propor criar e editar; cada pedido sai com o clique. Passar a ligado pede a senha. */
  writeEnabled: z.boolean(),
  /** O assistente do cliente, no portal. Passar a ligado pede a senha. */
  portalEnabled: z.boolean(),
  portalInstructions: z
    .string()
    .trim()
    .max(AI_PORTAL_INSTRUCTIONS_MAX, `Use até ${AI_PORTAL_INSTRUCTIONS_MAX} caracteres.`),
  portalModelId: z.uuid().nullable(),
  portalDailyPerCustomer: z
    .number("Informe um número.")
    .int("Use um número inteiro.")
    .min(1, "Use ao menos 1.")
    .max(AI_PORTAL_DAILY_MAX, `Use até ${AI_PORTAL_DAILY_MAX}.`),
  /** `null`: sem teto próprio, vale só a cota da organização. */
  portalMonthlyCap: z
    .number("Informe um número.")
    .int("Use um número inteiro.")
    .min(0, "Use zero ou mais.")
    .max(AI_PORTAL_CAP_MAX, `Use até ${AI_PORTAL_CAP_MAX.toLocaleString("pt-BR")}.`)
    .nullable(),
});

export const updateAiSettingsSchema = aiSettingsFieldsSchema
  .partial()
  .extend({
    /** Ao ligar: a versão do termo que está na tela. */
    acceptTerms: z.string().min(1).max(32).optional(),
    /** Obrigatória quando um interruptor passa a ligado. */
    identity: confirmIdentitySchema.optional(),
  })
  .refine(({ identity: _identity, acceptTerms: _terms, ...fields }) =>
    Object.values(fields).some((item) => item !== undefined), { message: "Nada para alterar." });

/** `PUT /api/admin/ai/settings`. Ligar pede o termo que está na tela e a senha; desligar, nada. */
export const updateAdminChatSchema = z.strictObject({
  enabled: z.boolean(),
  acceptTerms: z.string().min(1).max(32).optional(),
  identity: confirmIdentitySchema.optional(),
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;
export type AdminChatRequest = z.infer<typeof adminChatRequestSchema>;
export type PortalChatRequest = z.infer<typeof portalChatRequestSchema>;
export type UpdateAdminChat = z.infer<typeof updateAdminChatSchema>;
export type AiThreadsQuery = z.infer<typeof aiThreadsQuerySchema>;
export type UpdateAiThread = z.infer<typeof updateAiThreadSchema>;
export type AiSettingsFields = z.infer<typeof aiSettingsFieldsSchema>;
export type UpdateAiSettings = z.infer<typeof updateAiSettingsSchema>;

export const aiActivityPeriods = ["7", "30", "90"] as const;
export type AiActivityPeriod = (typeof aiActivityPeriods)[number];
export const AI_ACTIVITY_PAGE = 25;

/** `GET /api/ai/activity`: `period` em dias, contados para trás a partir de agora. */
export const aiActivityQuerySchema = z.object({
  period: z.enum(aiActivityPeriods).default("30"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type AiActivityQuery = z.infer<typeof aiActivityQuerySchema>;

/** Uma ferramenta usada pelo assistente. Não há argumento nem resultado: o banco não os guarda. */
export type AiActivityItem = {
  id: string;
  title: string;
  outcome: ToolOutcome;
  createdAt: string;
  /** `null`: a pessoa saiu. */
  person: string | null;
};
export type AiActivityPage = {
  items: AiActivityItem[];
  total: number;
  page: number;
  pageSize: number;
};

/** Um modelo que a pessoa pode escolher. */
export type AiModelOption = {
  id: string;
  label: string;
  capabilities: string[];
  /** Roda com a chave da organização: não gasta a cota do mês. */
  ownKey: boolean;
};

/** Texto versionado (termo do owner ou aviso da pessoa), em parágrafos de texto puro. */
export type AiLegalText = { version: string; title: string; paragraphs: string[] };

/** `GET /api/ai/config`, `GET /api/admin/ai/config` e `GET /api/portal/ai/config`. */
export type AiChatConfig = {
  notice: AiLegalText & { accepted: boolean };
  models: AiModelOption[];
  /** O que responde uma conversa sem modelo escolhido. `null`: a IA ainda não foi configurada. */
  defaultModel: AiModelOption | null;
  /** O provedor recusou a chave da organização, e o modelo padrão depende dela. */
  keyRefused: boolean;
  modelChoiceEnabled: boolean;
  /** As áreas que o assistente consulta para esta pessoa, com um modelo que use ferramentas. */
  areas: AiToolSet[];
  /** Do mês, na organização; do dia, no portal. `null`: o `/admin`, que só tem os tetos em dinheiro. */
  usage: { used: number; limit: number } | null;
  maxInputChars: number;
  /** Organização em somente leitura: o histórico abre, mensagem nova não. */
  readOnly: boolean;
  /** Quem administra o assistente vê o caminho para resolver o que falta. */
  canManage: boolean;
};

export type AiThreadItem = {
  id: string;
  title: string;
  status: AiThreadStatus;
  modelId: string | null;
  messageCount: number;
  lastMessageAt: string;
  activeTurn: boolean;
};

export type AiThreadList = { threads: AiThreadItem[]; nextCursor: string | null };

export type AiMessageItem = {
  id: string;
  seq: number;
  role: AiMessageRole;
  /** Partes da `UIMessage` do AI SDK, já filtradas no servidor. */
  parts: unknown[];
  status: AiMessageStatus;
  errorCode: string | null;
  /** Rótulo do modelo que respondeu, quando ele ainda está no catálogo. */
  modelLabel: string | null;
  createdAt: string;
};

export type AiDecisionStatus = "executed" | "failed" | "refused" | "expired" | "unknown";

/** O cartão de confirmação depois da decisão (`decision` na parte da ferramenta). Só a dona da conversa decide. */
export type AiDecision = {
  id: string;
  title: string;
  /** Texto puro. O que está entre aspas pode ser de terceiros. */
  lines: string[];
  status: AiDecisionStatus;
  /** Por que não foi feito. */
  code: string | null;
  at: string;
  record: { kind: "customer" | "conversation"; id: string } | null;
};

/** `POST /api/ai/threads/:id/confirmations/:confirmationId/confirm` e `…/refuse`. */
export type AiDecisionResult = {
  part: unknown;
  /** Há uma continuação a pedir (`kind: "continue"`). */
  continues: boolean;
};

/** `GET /api/ai/threads/:id`. As mensagens vêm da mais antiga para a mais nova dentro da página. */
export type AiThreadDetail = {
  thread: AiThreadItem & {
    /** Cheia, arquivada ou de um agente sem módulo: só leitura. */
    writable: boolean;
  };
  messages: AiMessageItem[];
  /** `before` da próxima página (mais antigas), ou `null`. */
  nextBefore: number | null;
  activeTurn: boolean;
};

/** `metadata` da mensagem do assistente, no início do stream. */
export type AiMessageMetadata = { modelLabel: string; fallback: boolean };

/** `GET /api/ai/settings`. */
export type AiSettings = AiSettingsFields & {
  /** O plano tem a feature? Sem ela, dá para ler e desligar, não ligar. */
  featureInPlan: boolean;
  monthlyLimit: number;
  terms: AiLegalText & { acceptedVersion: string | null; acceptedAt: string | null };
  /** O que este servidor oferece para ligar. */
  areas: Array<{ id: AiToolSet; personalData: boolean }>;
  models: AiModelOption[];
  /** Existe modelo com chave para responder agora? */
  configured: boolean;
  /** O provedor recusou a chave da organização, e o modelo padrão depende dela. */
  keyRefused: boolean;
  /** `null`: esta instalação ainda não oferece o assistente do portal. */
  portal: {
    /** Os que a plataforma liberou para clientes. */
    models: AiModelOption[];
    configured: boolean;
  } | null;
};

/** `GET /api/admin/ai/settings`: o interruptor do assistente da administração. */
export type AdminChatSettings = {
  enabled: boolean;
  /** Sem ele, não dá para ligar nem conversar. */
  twoFactorEnabled: boolean;
  /** Existe modelo com chave da plataforma para responder agora? */
  configured: boolean;
  terms: AiLegalText & { acceptedVersion: string | null; acceptedAt: string | null };
};

/** `GET /api/ai/usage`: contagem, sem conteúdo. */
export type AiTenantUsage = {
  /** Mês civil em UTC, `AAAA-MM`. */
  period: string;
  used: number;
  limit: number;
  byPerson: Array<{
    userId: string | null;
    /** `null`: a pessoa saiu da equipe. */
    name: string | null;
    messages: number;
  }>;
  /** Mensagens dos clientes no portal, com qualquer chave. `null`: sem o assistente do portal. */
  portal: { used: number; cap: number | null } | null;
};

/** `POST /api/ai/threads/:id/attachments`. `pages`: só de PDF. */
export type AiAttachment = {
  fileId: string;
  name: string;
  mime: string;
  size: number;
  pages?: number;
};

/** A parte `file` como a mensagem guarda: referência, nunca os bytes. */
export type AiFilePart = {
  type: "file";
  fileId: string;
  filename: string;
  mediaType: string;
  pages?: number;
};

export const isFilePart = (part: unknown): part is AiFilePart =>
  typeof part === "object" &&
  part !== null &&
  (part as AiFilePart).type === "file" &&
  typeof (part as AiFilePart).fileId === "string";

/**
 * Chave própria da organização (`/api/ai/keys`). Sem espaço nem acento: a chave vai em um cabeçalho
 * HTTP. As mensagens nunca repetem o que foi digitado.
 */
export const aiKeySecretSchema = z
  .string()
  .trim()
  .min(16, "A chave está incompleta.")
  .max(512, "A chave é longa demais.")
  .regex(/^[\x21-\x7e]+$/, "A chave não pode ter espaços nem acentos.");

export const saveAiKeySchema = z.strictObject({
  apiKey: aiKeySecretSchema,
  identity: confirmIdentitySchema,
});

export const removeAiKeySchema = z.strictObject({ identity: confirmIdentitySchema });

/** `GET /api/ai/keys`: um item por provedor registrado. A chave nunca volta. */
export type AiKeys = {
  providers: Array<{
    id: string;
    label: string;
    key: {
      last4: string;
      status: AiProviderKeyStatus;
      validatedAt: string | null;
      invalidAt: string | null;
    } | null;
  }>;
};
