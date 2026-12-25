import { asc, eq, ne, sql } from "drizzle-orm";
import { type Tx, withPlatformData } from "@/db/rls";
import { aiModel } from "@/db/schema";
import type { AiModelRow } from "@/db/schema/ai";
import { findAiProvider } from "@/lib/ai/registry";
import { hasPrice } from "@/lib/ai/usage";
import { type AuditAction, type AuditEntry, auditInTransaction } from "@/lib/audit";
import type { AdminAiModel, AiModelFields, UpdateAiModelFields } from "@/lib/schemas/ai";
import { notFound, TenantRuleError } from "@/lib/tenant/errors";

/**
 * Único leitor e escritor de `ai_model`. O cache em processo dura 30 s: com várias instâncias, desligar
 * um modelo em uma delas chega às outras nesse prazo.
 */

const CACHE_MS = 30_000;
let cached: { readAt: number; rows: Promise<AiModelRow[]> } | undefined;

export function resetCatalogCache() {
  cached = undefined;
}

const readAll = (tx: Tx) => tx.select().from(aiModel).orderBy(asc(aiModel.label), asc(aiModel.id));

export async function listCatalog({ fresh = false } = {}): Promise<AiModelRow[]> {
  if (!fresh && cached && Date.now() - cached.readAt < CACHE_MS) return cached.rows;

  const entry = { readAt: Date.now(), rows: withPlatformData(readAll) };
  cached = entry;

  try {
    return await entry.rows;
  } catch (error) {
    // Falha não fica no cache.
    if (cached === entry) cached = undefined;
    throw error;
  }
}

const asNumber = (value: string | null) => (value === null ? null : Number(value));
const asPrice = (value: number | null) => (value === null ? null : value.toFixed(6));

export function toAdminModel(row: AiModelRow): AdminAiModel {
  return {
    id: row.id,
    provider: row.provider,
    kind: row.kind,
    modelId: row.modelId,
    label: row.label,
    enabled: row.enabled,
    isDefault: row.isDefault,
    capabilities: row.capabilities,
    contextTokens: row.contextTokens,
    maxOutputTokens: row.maxOutputTokens,
    dimensions: row.dimensions,
    inputUsdPerMtok: asNumber(row.inputUsdPerMtok),
    outputUsdPerMtok: asNumber(row.outputUsdPerMtok),
    cacheReadUsdPerMtok: asNumber(row.cacheReadUsdPerMtok),
    cacheWriteUsdPerMtok: asNumber(row.cacheWriteUsdPerMtok),
    fallbackModelId: row.fallbackModelId,
    portalAllowed: row.portalAllowed,
    available: runsKind(row.provider, row.kind),
    priced: hasPrice(row),
  };
}

const rule = (code: string, message: string) => new TenantRuleError(400, code, message);

/** O provedor está registrado e tem modelos deste tipo? */
function runsKind(providerId: string, kind: AiModelRow["kind"]) {
  const provider = findAiProvider(providerId);
  return provider !== null && (kind !== "embedding" || Boolean(provider.createEmbeddingModel));
}

/**
 * Só o que faz sentido para o tipo é gravado. Modelo de vetores não tem saída, capacidades nem preço de
 * cache, e o preço de saída dele é zero (sem isso ele contaria como "sem preço"). Os campos que são uma
 * decisão (padrão, portal, reserva) não se apagam em silêncio: `assertRules` os recusa.
 */
function normalize(model: AiModelFields): AiModelFields {
  if (model.kind !== "embedding") return { ...model, dimensions: null };

  return {
    ...model,
    capabilities: [],
    maxOutputTokens: 0,
    outputUsdPerMtok: model.inputUsdPerMtok === null ? null : 0,
    cacheReadUsdPerMtok: null,
    cacheWriteUsdPerMtok: null,
  };
}

/** Regras que dependem da linha inteira; valem no cadastro e na edição, já com os campos juntos. */
function assertRules(model: AiModelFields, id: string | null, others: AiModelRow[]) {
  if (model.kind === "embedding") {
    if (model.isDefault || model.portalAllowed || model.fallbackModelId) {
      throw rule("AI_EMBEDDING_NOT_CHAT", "Modelo de vetores não é padrão, nem do portal, nem tem reserva.");
    }
    if (!model.dimensions) throw rule("AI_DIMENSIONS_REQUIRED", "Informe o tamanho do vetor.");
  } else if (model.maxOutputTokens < 1) {
    throw rule("AI_OUTPUT_REQUIRED", "Informe a saída máxima.");
  }
  if (model.isDefault && !model.enabled) {
    throw rule("AI_DEFAULT_DISABLED", "O modelo padrão precisa estar ligado.");
  }
  if (model.maxOutputTokens > model.contextTokens) {
    throw rule("AI_OUTPUT_TOO_LARGE", "A saída máxima não pode passar da janela de contexto.");
  }
  // O pacote da xAI só aceita imagem como arquivo: o PDF falharia no meio do turno.
  if (model.provider === "xai" && model.capabilities.includes("pdf")) {
    throw rule("AI_CAPABILITY_UNSUPPORTED", "A xAI não aceita PDF.");
  }
  if (others.some((row) => row.provider === model.provider && row.modelId === model.modelId)) {
    throw new TenantRuleError(409, "AI_MODEL_EXISTS", "Este modelo já está cadastrado.");
  }

  // Só modelo de conversa serve de reserva.
  const byId = new Map(others.filter((row) => row.kind === "chat").map((row) => [row.id, row]));
  let next = model.fallbackModelId;

  if (next && next !== id && !byId.has(next)) {
    throw rule("AI_FALLBACK_NOT_FOUND", "O modelo reserva não existe.");
  }
  // Segue a corrente de reservas. Se ela volta a este modelo, é ciclo.
  for (let hops = 0; next && hops <= others.length; hops += 1) {
    if (next === id) {
      throw rule("AI_FALLBACK_CYCLE", "O modelo reserva não pode voltar para este modelo.");
    }
    next = byId.get(next)?.fallbackModelId ?? null;
  }
}

const toColumns = (model: AiModelFields) => ({
  ...model,
  inputUsdPerMtok: asPrice(model.inputUsdPerMtok),
  outputUsdPerMtok: asPrice(model.outputUsdPerMtok),
  cacheReadUsdPerMtok: asPrice(model.cacheReadUsdPerMtok),
  cacheWriteUsdPerMtok: asPrice(model.cacheWriteUsdPerMtok),
});

/** Escritas uma por vez: duas edições simultâneas não fecham um ciclo nem criam dois padrões. */
async function write<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  const result = await withPlatformData(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('ai_model', 0))`);
    return fn(tx);
  });
  resetCatalogCache();

  return result;
}

type Actor = Pick<AuditEntry, "actor" | "ip">;

const record = (tx: Tx, action: AuditAction, row: AiModelRow, by: Actor) =>
  auditInTransaction(tx, action, {
    ...by,
    target: { type: "ai_model", id: row.id },
    metadata: { provider: row.provider, enabled: row.enabled, isDefault: row.isDefault },
  });

const clearDefault = (tx: Tx, exceptId?: string) =>
  tx
    .update(aiModel)
    .set({ isDefault: false })
    .where(exceptId ? ne(aiModel.id, exceptId) : eq(aiModel.isDefault, true));

export async function createModel(fields: AiModelFields, by: Actor): Promise<AdminAiModel> {
  if (!findAiProvider(fields.provider)) {
    throw rule("AI_PROVIDER_NOT_REGISTERED", "Este provedor não está em AI_PROVIDERS.");
  }
  if (!runsKind(fields.provider, fields.kind)) {
    throw rule("AI_CAPABILITY_UNSUPPORTED", "Este provedor não tem modelos de vetores.");
  }
  const input = normalize(fields);

  const row = await write(async (tx) => {
    assertRules(input, null, await readAll(tx));
    if (input.isDefault) await clearDefault(tx);

    const [created] = await tx.insert(aiModel).values(toColumns(input)).returning();
    if (!created) throw new Error("ai_model não foi criado");
    await record(tx, "ai.model_created", created, by);

    return created;
  });

  return toAdminModel(row);
}

export async function updateModel(
  id: string,
  changes: UpdateAiModelFields,
  by: Actor,
): Promise<AdminAiModel> {
  const row = await write(async (tx) => {
    const rows = await readAll(tx);
    const current = rows.find((item) => item.id === id);
    if (!current) throw notFound("Modelo não encontrado.");

    const { id: _id, available: _available, priced: _priced, ...before } = toAdminModel(current);
    const next = normalize({ ...before, ...changes });
    assertRules(
      next,
      id,
      rows.filter((item) => item.id !== id),
    );
    if (next.isDefault) await clearDefault(tx, id);

    const [updated] = await tx
      .update(aiModel)
      .set(toColumns(next))
      .where(eq(aiModel.id, id))
      .returning();
    if (!updated) throw notFound("Modelo não encontrado.");
    await record(tx, "ai.model_updated", updated, by);

    return updated;
  });

  return toAdminModel(row);
}

/** Quem o tinha como reserva fica sem reserva; a conversa presa a ele volta ao padrão. */
export async function deleteModel(id: string, by: Actor) {
  await write(async (tx) => {
    const [deleted] = await tx.delete(aiModel).where(eq(aiModel.id, id)).returning();
    if (!deleted) throw notFound("Modelo não encontrado.");
    await record(tx, "ai.model_deleted", deleted, by);
  });
}
