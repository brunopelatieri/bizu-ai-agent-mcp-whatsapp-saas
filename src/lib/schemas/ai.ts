import { z } from "zod";
import { aiCapabilities, aiModelKinds } from "@/lib/ai/constants";
import { confirmIdentitySchema } from "@/lib/schemas/lgpd";

/** Contratos de `/api/admin/ai/*` e dos formulários de `/admin/ia`. */

/** Dólares por milhão de tokens. Vazio (`null`) deixa o modelo fora da chave da plataforma. */
const priceSchema = z
  .number("Informe um número.")
  .min(0, "Não pode ser negativo.")
  .max(100_000, "Valor muito alto.")
  .refine((value) => Number(value.toFixed(6)) === value, "Use até seis casas decimais.")
  .nullable();

const wholeSchema = z
  .number("Informe um número.")
  .int("Use um número inteiro.")
  .max(100_000_000, "Valor muito alto.");

const tokensSchema = wholeSchema.min(1, "Informe ao menos 1.");

const fields = {
  modelId: z
    .string()
    .trim()
    .min(1, "Informe o id do modelo no provedor.")
    .max(200, "Use até 200 caracteres.")
    .regex(/^[\w.:/@~-]+$/, "Use o id exato do provedor, sem espaços."),
  label: z.string().trim().min(1, "Informe o nome.").max(80, "Use até 80 caracteres."),
  enabled: z.boolean(),
  isDefault: z.boolean(),
  capabilities: z
    .array(z.enum(aiCapabilities))
    .max(aiCapabilities.length)
    .transform((values) => aiCapabilities.filter((value) => values.includes(value))),
  contextTokens: tokensSchema,
  /** Zero só em modelo de vetores: quem confere é o catálogo, que vê a linha inteira. */
  maxOutputTokens: wholeSchema.min(0, "Não pode ser negativo."),
  /** Só em modelo de vetores. Uma base de conhecimento aceita os de 1536. */
  dimensions: z
    .number("Informe um número.")
    .int("Use um número inteiro.")
    .min(1, "Informe ao menos 1.")
    .max(16_000, "O pgvector guarda até 16.000.")
    .nullable(),
  inputUsdPerMtok: priceSchema,
  outputUsdPerMtok: priceSchema,
  cacheReadUsdPerMtok: priceSchema,
  cacheWriteUsdPerMtok: priceSchema,
  fallbackModelId: z.uuid().nullable(),
  portalAllowed: z.boolean(),
};

/** O modelo sem a prova de identidade: é o que o formulário edita. */
export const aiModelFieldsSchema = z.strictObject({
  provider: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/, "Escolha o provedor."),
  /** Não muda na edição, como o provedor. */
  kind: z.enum(aiModelKinds).default("chat"),
  ...fields,
  // O padrão vale só no cadastro: na edição parcial, ele apagaria o tamanho de um modelo de vetores.
  dimensions: fields.dimensions.default(null),
});

export const createAiModelSchema = aiModelFieldsSchema.extend({
  identity: confirmIdentitySchema,
});

/** O provedor não muda: preço e id são dele. Para trocar, cadastre outro modelo. */
export const updateAiModelSchema = z
  .strictObject({ ...fields })
  .partial()
  .extend({ identity: confirmIdentitySchema });

export const deleteAiModelSchema = z.strictObject({ identity: confirmIdentitySchema });

export const AI_USAGE_DAYS = [7, 30, 90] as const;

export const aiUsageQuerySchema = z.object({
  days: z.coerce
    .number()
    .refine((value) => (AI_USAGE_DAYS as readonly number[]).includes(value), "Período inválido.")
    .default(7),
});

export type AiModelFields = z.infer<typeof aiModelFieldsSchema>;
export type UpdateAiModelFields = Partial<Omit<AiModelFields, "provider" | "kind">>;

export type AdminAiProvider = { id: string; label: string; envKey: string; hasKey: boolean };

export type AdminAiModel = AiModelFields & {
  id: string;
  /** O provedor está em `AI_PROVIDERS`? Fora dele, o modelo fica na lista e não roda. */
  available: boolean;
  /** Tem preço de entrada e de saída? Sem eles não roda com a chave da plataforma. */
  priced: boolean;
};

type UsageTotalsView = {
  turns: number;
  failures: number;
  /** Dólares pagos com as chaves da plataforma. */
  platformUsd: number;
  /** Dólares estimados com as chaves das organizações. */
  tenantUsd: number;
};

export type AdminAiUsage = {
  days: number;
  /** Dia em UTC, `AAAA-MM-DD`. */
  since: string;
  today: { spentUsd: number; budgetUsd: number; tenantShareUsd: number };
  byTenantDay: Array<
    UsageTotalsView & { day: string; tenantId: string | null; tenantName: string | null }
  >;
  /** Há mais linhas em `byTenantDay` do que as devolvidas: faltam os dias mais antigos. */
  truncated: boolean;
  byModel: Array<
    UsageTotalsView & {
      provider: string;
      modelId: string;
      inputTokens: number;
      outputTokens: number;
    }
  >;
};
