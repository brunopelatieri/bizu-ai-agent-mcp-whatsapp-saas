import type { AiModelRow } from "@/db/schema/ai";
import { listCatalog } from "@/lib/ai/catalog";
import type { AiKeyOrigin, AiSurface } from "@/lib/ai/constants";
import { AiError } from "@/lib/ai/errors";
import { type AiKey, platformKey, type TenantKeyState, tenantKey } from "@/lib/ai/keys";
import { findAiProvider } from "@/lib/ai/registry";
import type { AiProviderModule, ModelRef, ResolvedEmbedding, ResolvedModel } from "@/lib/ai/types";
import { hasPrice } from "@/lib/ai/usage";

/** O que a organização decidiu. A tabela (`ai_tenant_setting`) chega na fase AC2. */
export type TenantModelPreferences = {
  defaultModelId: string | null;
  portalModelId: string | null;
  allowModelChoice: boolean;
};

export type ResolveDeps = {
  catalog(): Promise<AiModelRow[]>;
  provider(id: string): AiProviderModule | null;
  preferences(tenantId: string): Promise<TenantModelPreferences>;
  tenantKey(tenantId: string, provider: string): Promise<TenantKeyState>;
  platformKey(provider: AiProviderModule): AiKey | null;
};

const defaults: ResolveDeps = {
  catalog: listCatalog,
  provider: findAiProvider,
  // Até a AC2: sem preferência gravada, vale o padrão da plataforma.
  preferences: async () => ({ defaultModelId: null, portalModelId: null, allowModelChoice: true }),
  tenantKey,
  platformKey,
};

export type ResolveInput = {
  tenantId: string | null;
  surface: AiSurface;
  /** O modelo gravado na conversa, se a pessoa trocou. */
  threadModel?: ModelRef | null;
};

export const modelRef = (model: Pick<AiModelRow, "provider" | "modelId">): ModelRef =>
  `${model.provider}:${model.modelId}`;

/** O modelo pode rodar nesta superfície? Devolve o provedor, ou `null`. */
function usable(model: AiModelRow | undefined, surface: AiSurface, deps: ResolveDeps) {
  if (!model?.enabled || model.kind !== "chat") return null;
  if (surface === "portal" && !model.portalAllowed) return null;

  return deps.provider(model.provider);
}

/**
 * A chave para o provedor. **A chave própria recusada nunca cai para a da plataforma**: seria a
 * plataforma pagando, sem ninguém ter decidido, o uso de quem escolheu pagar o próprio.
 */
async function pickKey(
  provider: AiProviderModule,
  { tenantId, surface }: Pick<ResolveInput, "tenantId" | "surface">,
  deps: ResolveDeps,
): Promise<AiKey> {
  if (tenantId && surface !== "admin") {
    const own = await deps.tenantKey(tenantId, provider.id);

    if (own.status === "active") return own.key;
    if (own.status === "invalid") throw new AiError("AI_KEY_INVALID");
  }

  const platform = deps.platformKey(provider);
  if (!platform) throw new AiError("AI_NO_KEY");

  return platform;
}

/**
 * Da referência pedida ao modelo, provedor e chave que vão rodar. Ordem, parando no primeiro válido:
 * conversa, organização, padrão da plataforma. Lança `AI_NO_MODEL`, `AI_NO_KEY` ou `AI_KEY_INVALID`.
 */
export async function resolveModel(
  input: ResolveInput,
  overrides: Partial<ResolveDeps> = {},
): Promise<ResolvedModel> {
  const deps = { ...defaults, ...overrides };
  const { tenantId, surface } = input;
  const catalog = await deps.catalog();
  const preferences = tenantId ? await deps.preferences(tenantId) : null;
  const byId = (id: string | null | undefined) => catalog.find((model) => id && model.id === id);
  const candidates = [
    preferences?.allowModelChoice === false
      ? undefined
      : catalog.find((model) => modelRef(model) === input.threadModel),
    byId(surface === "portal" ? preferences?.portalModelId : preferences?.defaultModelId),
    catalog.find((model) => model.isDefault),
  ];

  for (const model of candidates) {
    const provider = usable(model, surface, deps);
    if (!model || !provider) continue;

    const key = await pickKey(provider, input, deps);
    // Custo sem medida é falha fechada: sem preço, a chave da plataforma não roda.
    if (key.origin === "platform" && !hasPrice(model)) continue;

    return { model, provider, key, surface, tenantId };
  }

  throw new AiError("AI_NO_MODEL");
}

/**
 * O modelo reserva, com as mesmas condições de `resolveModel` e **a mesma origem de chave** do turno.
 * `null`: sem reserva que sirva, e o turno termina em `AI_PROVIDER_UNAVAILABLE`.
 */
export async function resolveFallback(
  { model, key, surface, tenantId }: ResolvedModel,
  overrides: Partial<ResolveDeps> = {},
): Promise<ResolvedModel | null> {
  const deps = { ...defaults, ...overrides };
  if (!model.fallbackModelId) return null;

  const fallback = (await deps.catalog()).find(({ id }) => id === model.fallbackModelId);
  const provider = usable(fallback, surface, deps);
  if (!fallback || !provider) return null;

  const next = await keyOfOrigin(key.origin, provider, tenantId, deps);
  if (!next || (next.origin === "platform" && !hasPrice(fallback))) return null;

  return { model: fallback, provider, key: next, surface, tenantId };
}

async function keyOfOrigin(
  origin: AiKeyOrigin,
  provider: AiProviderModule,
  tenantId: string | null,
  deps: ResolveDeps,
): Promise<AiKey | null> {
  if (origin === "platform") return deps.platformKey(provider);
  if (!tenantId) return null;

  const own = await deps.tenantKey(tenantId, provider.id);
  return own.status === "active" ? own.key : null;
}

/**
 * O modelo de vetores de uma referência, com provedor e chave. Sem substituto: outro modelo geraria
 * vetores que não se comparam com os já gravados. Lança `AI_NO_MODEL`, `AI_NO_KEY` ou
 * `AI_KEY_INVALID`, como `resolveModel`.
 */
export async function resolveEmbedding(
  { tenantId, modelRef: ref }: { tenantId: string; modelRef: string },
  overrides: Partial<ResolveDeps> = {},
): Promise<ResolvedEmbedding> {
  const deps = { ...defaults, ...overrides };
  const model = (await deps.catalog()).find((row) => modelRef(row) === ref);
  const provider = model?.enabled && model.kind === "embedding" ? deps.provider(model.provider) : null;
  if (!model || !provider?.createEmbeddingModel) throw new AiError("AI_NO_MODEL");

  const key = await pickKey(provider, { tenantId, surface: "app" }, deps);
  if (key.origin === "platform" && !hasPrice(model)) throw new AiError("AI_NO_MODEL");

  return {
    model,
    provider: provider as ResolvedEmbedding["provider"],
    key,
    tenantId,
  };
}
