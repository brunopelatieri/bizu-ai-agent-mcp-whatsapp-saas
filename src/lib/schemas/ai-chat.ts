import { z } from "zod";
import type {
  AiMessageRole,
  AiMessageStatus,
  AiProviderKeyStatus,
  AiThreadStatus,
} from "@/lib/ai/constants";
import { confirmIdentitySchema } from "@/lib/schemas/lgpd";

/**
 * Contratos de `/api/ai/*`, compartilhados com a tela. Corpo sempre estrito: `messages`, `system`,
 * `tools`, `model` ou qualquer outra chave vinda do navegador é 400 (C13).
 */

export const AI_THREAD_TITLE_MAX = 80;
export const AI_INSTRUCTIONS_MAX = 2_000;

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

export const chatRequestSchema = z
  .strictObject({
    threadId: z.uuid(),
    kind: z.enum(["message", "continue"]),
    message: z
      .strictObject({
        // O teto real é `AI_MAX_INPUT_CHARS`, conferido na rota.
        text: z
          .string()
          // O Postgres não guarda o caractere nulo.
          .transform((text) => text.replaceAll("\u0000", ""))
          .pipe(
            z.string().trim().min(1, "Escreva uma mensagem.").max(8_000, "Mensagem longa demais."),
          ),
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
  })
  .refine(({ kind, message }) => (kind === "message") === (message !== undefined), {
    message: "Pedido inválido.",
  });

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

/**
 * O que o formulário de `/app/configuracoes/ia` edita nesta fase. Áreas, escrita, exclusão, dados de
 * clientes e portal entram com as fases AC3, AC4 e AC8: até lá, mandar um deles é 400.
 */
export const aiSettingsFieldsSchema = z.strictObject({
  enabled: z.boolean(),
  modelChoiceEnabled: z.boolean(),
  defaultModelId: z.uuid().nullable(),
  instructions: z
    .string()
    .trim()
    .max(AI_INSTRUCTIONS_MAX, `Use até ${AI_INSTRUCTIONS_MAX} caracteres.`),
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

export type ChatRequest = z.infer<typeof chatRequestSchema>;
export type AiThreadsQuery = z.infer<typeof aiThreadsQuerySchema>;
export type UpdateAiThread = z.infer<typeof updateAiThreadSchema>;
export type AiSettingsFields = z.infer<typeof aiSettingsFieldsSchema>;
export type UpdateAiSettings = z.infer<typeof updateAiSettingsSchema>;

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

/** `GET /api/ai/config`. */
export type AiChatConfig = {
  notice: AiLegalText & { accepted: boolean };
  models: AiModelOption[];
  /** O que responde uma conversa sem modelo escolhido. `null`: a IA ainda não foi configurada. */
  defaultModel: AiModelOption | null;
  /** O provedor recusou a chave da organização, e o modelo padrão depende dela. */
  keyRefused: boolean;
  modelChoiceEnabled: boolean;
  usage: { used: number; limit: number };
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
  models: AiModelOption[];
  /** Existe modelo com chave para responder agora? */
  configured: boolean;
  /** O provedor recusou a chave da organização, e o modelo padrão depende dela. */
  keyRefused: boolean;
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
