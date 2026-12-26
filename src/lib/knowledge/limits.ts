import { KNOWLEDGE_FEATURE } from "@/lib/billing/constants";
import { loadEffectivePlan } from "@/lib/billing/features";
import { getEnv } from "@/lib/env";
import type { ExtractLimits } from "@/lib/knowledge/extract";
import { TenantRuleError } from "@/lib/tenant/errors";

/** Os tetos da base de conhecimento (`spec-conhecimento.md`, "Limites"). */

/** Documentos preparados por organização por dia (UTC): freia o gasto com vetores (A48). */
export const DAILY_DOCUMENT_LIMIT = 200;

/**
 * Trechos somados que uma busca alcança (KB0: cerca de 1 s). Passando disso, ficam as bases
 * atualizadas por último que cabem, e a resposta diz quais saíram. **Proposta da spec, a confirmar
 * pelo proprietário**: o número e a regra de corte.
 */
export const SEARCH_MAX_CHUNKS = 100_000;

/**
 * Distância de cosseno acima da qual o trecho é descartado. **Proposta medida em 2026-12-25, aguarda
 * a confirmação do proprietário** (`kb0-inventario.md`, item 7): é o menor valor que não perde resposta
 * certa em nenhum dos três modelos medidos. Só corta o muito distante; nos modelos Gemini, nada.
 */
export const SEARCH_MAX_DISTANCE = 0.69;

/** Texto somado de uma resposta: seis trechos inteiros de 1.600 caracteres e sobra. */
export const SEARCH_MAX_CHARS = 10_000;

/**
 * Trechos por chamada de vetores na troca de modelo: uma janela do `embedModel` (2 × 64), que assim
 * grava o que pagou antes de o teto do dia ser conferido de novo.
 */
export const REINDEX_BATCH = 128;

/** Uma troca de modelo por base neste intervalo: freia o gasto com vetores (A48). */
export const REINDEX_INTERVAL_MS = 24 * 3600_000;

export const extractLimits = (): ExtractLimits => ({
  maxChars: getEnv().KNOWLEDGE_MAX_DOC_CHARS,
  timeoutMs: 30_000,
  memoryMb: 512,
});

/**
 * Bases e documentos que o plano permite, ou `null` sem a feature. Limite ausente ou `null` vale
 * **zero**, nunca ilimitado (A35).
 */
export async function knowledgeLimits(tenantId: string) {
  const plan = await loadEffectivePlan(tenantId);
  if (!plan?.features.includes(KNOWLEDGE_FEATURE)) return null;

  return {
    bases: plan.limits.knowledge_bases ?? 0,
    documents: plan.limits.knowledge_documents ?? 0,
  };
}

export async function requireKnowledgeLimits(tenantId: string) {
  const limits = await knowledgeLimits(tenantId);
  if (!limits) {
    throw new TenantRuleError(
      403,
      "KNOWLEDGE_NOT_IN_PLAN",
      "A base de conhecimento não faz parte do plano desta organização.",
    );
  }

  return limits;
}

export const planLimitReached = (limit: number, label: string) =>
  new TenantRuleError(
    403,
    "PLAN_LIMIT_REACHED",
    `Seu plano permite até ${limit} ${label}. Mude de plano para continuar.`,
  );
