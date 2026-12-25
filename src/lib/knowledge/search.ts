import { logError } from "@/api/log";
import { sqlState } from "@/db/errors";
import { withTenant } from "@/db/rls";
import type { KnowledgeAudience } from "@/db/schema/knowledge";
import { KNOWLEDGE_DIMENSIONS } from "@/lib/ai/constants";
import { AiError } from "@/lib/ai/errors";
import { type EmbedModelInput, embedModel } from "@/lib/ai/run";
import { searchableBases, stillExternal } from "@/lib/knowledge/base-store";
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

export type KnowledgeSearchInput = {
  tenantId: string;
  /** Quem perguntou, para a medição do uso. `null`: trabalho sem pessoa. */
  userId: string | null;
  query: string;
  /**
   * O que quem chama pode ler. `"all"`: todas as bases da organização (`knowledge:read`). Lista: só
   * essas; **vazia significa nenhuma**. Numa execução de agente, as bases da versão.
   */
  allowedBaseIds: "all" | readonly string[];
  /** As pedidas: só escolhem entre as permitidas. */
  baseIds?: readonly string[];
  /** `external`: a resposta vai a clientes. Só bases externas, sem documento sinalizado pendente. */
  audience: KnowledgeAudience;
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

/** Uma transação que só consulta: os vetores já estão prontos quando ela abre. */
const nearest: SearchDeps["nearest"] = (tenantId, { queries, audience, limit }) =>
  withTenant(tenantId, async (tx) => {
    const found: NearestChunk[] = [];
    for (const query of queries) {
      // Entre a escolha das bases e a consulta há a chamada ao provedor: a base pode ter voltado a
      // ser interna.
      const external =
        audience === "external" ? await stillExternal(tx, query.baseIds) : undefined;
      const baseIds = external ? query.baseIds.filter((id) => external.has(id)) : query.baseIds;
      if (baseIds.length === 0) continue;
      found.push(...(await nearestChunks(tx, { ...query, baseIds, audience, limit })));
    }
    const closest = found.sort((a, b) => a.distance - b.distance).slice(0, limit);
    const titles = await documentTitles(tx, [...new Set(closest.map((item) => item.documentId))]);

    return closest.map(({ meta, ...item }) => ({
      ...item,
      page: meta.page,
      title: titles.get(item.documentId) ?? "",
    }));
  });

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

export const createSearch =
  (deps: SearchDeps) =>
  async (input: KnowledgeSearchInput): Promise<KnowledgeSearchResult> => {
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
      throw searchFailed(error);
    }
  };

/** **Nunca chame dentro de uma transação**: o vetor vem do provedor. */
export const searchKnowledge = createSearch({
  listBases: searchableBases,
  embedQuery: embedModel,
  nearest,
});
