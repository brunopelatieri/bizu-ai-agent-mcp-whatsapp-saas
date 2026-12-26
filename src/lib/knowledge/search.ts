import { logError } from "@/api/log";
import { sqlState } from "@/db/errors";
import { withTenant } from "@/db/rls";
import type { KnowledgeAudience } from "@/db/schema/knowledge";
import { KNOWLEDGE_DIMENSIONS } from "@/lib/ai/constants";
import { AiError } from "@/lib/ai/errors";
import { type EmbedModelInput, embedModel } from "@/lib/ai/run";
import { embeddingModelsOf, searchableBases } from "@/lib/knowledge/base-store";
import { type NearestChunk, nearestChunks } from "@/lib/knowledge/chunk-store";
import { documentTitles } from "@/lib/knowledge/document-store";
import { SEARCH_MAX_CHARS, SEARCH_MAX_CHUNKS, SEARCH_MAX_DISTANCE } from "@/lib/knowledge/limits";
import {
  type KnowledgeSearchResult,
  SEARCH_DEFAULT_RESULTS,
  SEARCH_MAX_RESULTS,
} from "@/lib/schemas/knowledge";
import { TenantRuleError } from "@/lib/tenant/errors";

/**
 * A busca na base de conhecimento (`spec-conhecimento.md`, "Busca"). Não conhece a requisição: quem
 * chama já conferiu permissão, plano e modo da organização, e diz o que a pessoa pode ler. A rota e,
 * depois, a ferramenta dos agentes e do chat são cascas sobre ela.
 *
 * **Falha não é vazio**: modelo fora do ar, chave recusada ou teto estourado lançam
 * `TenantRuleError`; lista vazia quer dizer que nada foi encontrado. A pergunta e o conteúdo dos
 * trechos nunca vão para log.
 */

/**
 * O alcance anda junto com a audiência: quem responde a clientes diz **quais** bases, nunca todas.
 * `internal`: a resposta fica com a equipe. `external`: vai a clientes; só bases externas, sem
 * documento sinalizado pendente.
 */
type Reach =
  | { audience: "internal"; allowedBaseIds: "all" | readonly string[] }
  | { audience: "external"; allowedBaseIds: readonly string[] };

export type KnowledgeSearchInput = Reach & {
  tenantId: string;
  /** Quem perguntou, para a medição do uso. `null`: trabalho sem pessoa. */
  userId: string | null;
  query: string;
  /** As pedidas: só escolhem entre as permitidas. */
  baseIds?: readonly string[];
  limit?: number;
  /** A execução a que o gasto do vetor pertence. */
  runId?: string;
};

type SearchableBase = Awaited<ReturnType<typeof searchableBases>>[number];
type ModelQuery = { modelRef: string; baseIds: string[]; vector: number[] };
type Found = NearestChunk & { title: string };

export type SearchDeps = {
  listBases: typeof searchableBases;
  embedQuery(input: EmbedModelInput): Promise<{ vectors: number[][] }>;
  nearest(
    tenantId: string,
    input: { queries: ModelQuery[]; audience: KnowledgeAudience; limit: number },
  ): Promise<Array<Omit<Found, "meta"> & { page?: number }>>;
};

/** A troca de modelo de uma base virou entre o vetor da pergunta e a consulta: refaz a busca. */
export class ModelSwitched extends Error {
  override name = "ModelSwitched";
}

/** Uma transação que só consulta: os vetores já estão prontos quando ela abre. */
const nearest: SearchDeps["nearest"] = (tenantId, { queries, audience, limit }) =>
  withTenant(tenantId, async (tx) => {
    const found: NearestChunk[] = [];
    for (const query of queries) {
      found.push(...(await nearestChunks(tx, { ...query, audience, limit })));
    }
    // Conferido **depois** da consulta: se o modelo ainda é o mesmo, ela não cruzou a virada, que
    // esvaziaria o resultado sem erro ("falha não é vazio").
    const models = await embeddingModelsOf(
      tx,
      queries.flatMap((query) => query.baseIds),
    );
    for (const { modelRef, baseIds } of queries) {
      if (baseIds.some((id) => (models.get(id) ?? modelRef) !== modelRef)) throw new ModelSwitched();
    }
    const closest = found.sort((a, b) => a.distance - b.distance).slice(0, limit);
    const titles = await documentTitles(tx, [...new Set(closest.map((item) => item.documentId))]);

    return closest.map(({ meta, ...item }) => ({
      ...item,
      page: meta.page,
      title: titles.get(item.documentId) ?? "",
    }));
  });

/**
 * Falha fechada: a audiência de uma execução vem de fora do tipo (jsonb, payload de job), e só
 * `internal` exato abre as bases internas. Externa sem lista é erro de quem chama, nunca "todas".
 *
 * `allowedBaseIds` é o que quem chama pode ler: `"all"` são todas as bases da organização
 * (`knowledge:read`); lista **vazia significa nenhuma**. Numa execução de agente, as da versão.
 */
function closed(request: KnowledgeSearchInput): KnowledgeSearchInput {
  if (request.audience === "internal") return request;
  if (!Array.isArray(request.allowedBaseIds)) {
    throw new Error("knowledge.search: audiência externa pede a lista de bases");
  }

  return { ...request, audience: "external", allowedBaseIds: request.allowedBaseIds };
}

/** As bases pedidas que a pessoa pode ler. Sem pedido, todas as permitidas. */
function wantedBases({ allowedBaseIds, baseIds }: KnowledgeSearchInput) {
  if (!baseIds) return allowedBaseIds;

  return allowedBaseIds === "all" ? baseIds : baseIds.filter((id) => allowedBaseIds.includes(id));
}

/**
 * O teto de trechos por consulta: das atualizadas por último para as mais antigas, entra a base que
 * ainda cabe. As que não cabem são devolvidas, nunca cortadas em silêncio.
 */
function withinCeiling(bases: SearchableBase[]) {
  const used: SearchableBase[] = [];
  const skipped: SearchableBase[] = [];
  let total = 0;
  const recent = [...bases].sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());

  for (const base of recent) {
    if (base.chunks === 0) continue;
    if (total + base.chunks > SEARCH_MAX_CHUNKS) {
      skipped.push(base);
      continue;
    }
    total += base.chunks;
    used.push(base);
  }

  return { used, skipped };
}

const searchFailed = (error: unknown) => {
  if (!(error instanceof AiError)) {
    // Erro novo, só com o nome e o código: o do banco traz o vetor e o conteúdo nos parâmetros.
    const name = error instanceof Error ? error.name : "?";
    const cause = [name, sqlState(error)].filter(Boolean).join(" ");
    logError("Falha na busca da base de conhecimento", new Error(`knowledge.search (${cause})`));

    return new TenantRuleError(
      503,
      "KNOWLEDGE_SEARCH_FAILED",
      "A busca não foi feita. Tente de novo.",
    );
  }

  const details = { reason: error.aiCode };
  if (error.aiCode === "AI_NO_MODEL") {
    return new TenantRuleError(
      503,
      "KNOWLEDGE_MODEL_UNAVAILABLE",
      "O modelo de vetores desta base não está disponível. Avise o responsável.",
      details,
    );
  }
  const reason =
    error.aiCode === "AI_BUDGET_REACHED"
      ? "O limite de uso de IA de hoje acabou."
      : error.message;

  return new TenantRuleError(
    error.status === 502 ? 502 : 503,
    "KNOWLEDGE_SEARCH_FAILED",
    `A busca não foi feita. ${reason}`,
    details,
  );
};

/** Um vetor da pergunta por modelo distinto entre as bases (quase sempre um). */
async function queryVectors(
  deps: SearchDeps,
  { tenantId, userId, query, runId }: KnowledgeSearchInput,
  bases: SearchableBase[],
) {
  const byModel = new Map<string, string[]>();
  for (const base of bases) {
    byModel.set(base.embeddingModelRef, [...(byModel.get(base.embeddingModelRef) ?? []), base.id]);
  }

  const queries: ModelQuery[] = [];
  for (const [modelRef, baseIds] of byModel) {
    const { vectors } = await deps.embedQuery({
      purpose: "embedding",
      modelRef,
      values: [query],
      kind: "query",
      tenantId,
      userId,
      runId,
    });
    const [vector] = vectors;
    if (vector?.length !== KNOWLEDGE_DIMENSIONS) throw new AiError("AI_ERROR");
    queries.push({ modelRef, baseIds, vector });
  }

  return queries;
}

/** Os trechos na ordem, até o teto de texto: o que passa dele é cortado. */
function shape(found: Awaited<ReturnType<SearchDeps["nearest"]>>, bases: SearchableBase[]) {
  const names = new Map(bases.map((base) => [base.id, base.name]));
  const matches: KnowledgeSearchResult["matches"] = [];
  let room = SEARCH_MAX_CHARS;

  for (const item of found) {
    if (item.distance > SEARCH_MAX_DISTANCE || room <= 0) break;
    const content = item.content.slice(0, room);
    room -= content.length;
    matches.push({
      content,
      relevance: Math.round((1 - item.distance) * 10_000) / 10_000,
      ...(item.page !== undefined && { page: item.page }),
      base: { id: item.baseId, name: names.get(item.baseId) ?? "" },
      document: { id: item.documentId, title: item.title },
    });
  }

  return matches;
}

async function search(
  deps: SearchDeps,
  input: KnowledgeSearchInput,
  retry: boolean,
): Promise<KnowledgeSearchResult> {
  const limit = Math.min(input.limit ?? SEARCH_DEFAULT_RESULTS, SEARCH_MAX_RESULTS);
  const bases = await deps.listBases(input.tenantId, wantedBases(input), input.audience);
  const { used, skipped } = withinCeiling(bases);
  const skippedBases = skipped.map(({ id, name }) => ({ id, name }));
  if (used.length === 0) return { matches: [], skippedBases };

  try {
    const queries = await queryVectors(deps, input, used);
    const found = await deps.nearest(input.tenantId, {
      queries,
      audience: input.audience,
      limit,
    });

    return { matches: shape(found, used), skippedBases };
  } catch (error) {
    // Uma vez: a troca é de sentido único, e só há uma por dia em cada base.
    if (error instanceof ModelSwitched && retry) return search(deps, input, false);
    throw searchFailed(error);
  }
}

export const createSearch = (deps: SearchDeps) => async (request: KnowledgeSearchInput) =>
  search(deps, closed(request), true);

/** **Nunca chame dentro de uma transação**: o vetor vem do provedor. */
export const searchKnowledge = createSearch({
  listBases: searchableBases,
  embedQuery: embedModel,
  nearest,
});
