import { describe, expect, it, vi } from "vitest";
import { logError } from "@/api/log";
import { AiError } from "@/lib/ai/errors";
import { SEARCH_MAX_CHARS, SEARCH_MAX_CHUNKS, SEARCH_MAX_DISTANCE } from "@/lib/knowledge/limits";
import { createSearch, ModelSwitched, type SearchDeps } from "@/lib/knowledge/search";
import { SEARCH_DEFAULT_RESULTS } from "@/lib/schemas/knowledge";
import { TenantRuleError } from "@/lib/tenant/errors";

vi.mock("@/api/log", () => ({ logError: vi.fn() }));

/** A busca sem banco nem provedor: falha diferente de vazio, limiar, teto e corte do texto. */

const VECTOR = Array.from({ length: 1536 }, () => 0.5);

const base = (id: string, chunks = 10, minute = 0, embeddingModelRef = "alfa:v1") => ({
  id,
  name: `Base ${id}`,
  embeddingModelRef,
  chunks,
  updatedAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
});

const match = (distance: number, content = "trecho", page?: number) => ({
  distance,
  content,
  page,
  baseId: "a",
  documentId: "doc",
  title: "Documento",
});

function scenario(overrides: Partial<SearchDeps> = {}) {
  const deps = {
    listBases: vi.fn<SearchDeps["listBases"]>(overrides.listBases ?? (async () => [base("a")])),
    embedQuery: vi.fn<SearchDeps["embedQuery"]>(overrides.embedQuery ?? (async () => ({ vectors: [VECTOR] }))),
    nearest: vi.fn<SearchDeps["nearest"]>(overrides.nearest ?? (async () => [match(0)])),
  };

  return { deps, search: createSearch(deps) };
}

const input = {
  tenantId: "t",
  userId: "u",
  query: "férias",
  allowedBaseIds: "all",
  audience: "internal",
} as const;

const failure = async (run: Promise<unknown>) => {
  const error = await run.then(
    () => null,
    (thrown: unknown) => thrown,
  );
  expect(error).toBeInstanceOf(TenantRuleError);

  return error as TenantRuleError;
};

describe("quem entra na consulta", () => {
  it("sem base nenhuma, responde vazio sem chamar o provedor", async () => {
    const { deps, search } = scenario({ listBases: async () => [] });

    expect(await search(input)).toEqual({ matches: [], skippedBases: [] });
    expect(deps.embedQuery).not.toHaveBeenCalled();
    expect(deps.nearest).not.toHaveBeenCalled();
  });

  it("lista permitida vazia é nenhuma base, e não todas", async () => {
    const { deps, search } = scenario();

    await search({ ...input, allowedBaseIds: [] });

    expect(deps.listBases).toHaveBeenCalledWith("t", [], "internal");
  });

  it("as pedidas só escolhem entre as permitidas", async () => {
    const { deps, search } = scenario();

    await search({ ...input, allowedBaseIds: ["a", "b"], baseIds: ["b", "c"] });
    await search({ ...input, baseIds: ["c"] });
    await search(input);
    await search({ ...input, allowedBaseIds: ["a"] });

    expect(deps.listBases.mock.calls.map((call) => call[1])).toEqual([["b"], ["c"], "all", ["a"]]);
  });

  it.each([undefined, null, "", "Internal", "externo"])(
    "audiência que não é exatamente internal (%s) vale como externa",
    async (audience) => {
      const { deps, search } = scenario();

      await search({ ...input, audience, allowedBaseIds: ["a"] } as never);

      expect(deps.listBases).toHaveBeenCalledWith("t", ["a"], "external");
      expect(deps.nearest.mock.calls[0]?.[1].audience).toBe("external");
    },
  );

  it("resposta a clientes nunca lê todas as bases: a lista vem de quem chama", async () => {
    const { deps, search } = scenario();

    await expect(search({ ...input, audience: "external" } as never)).rejects.toThrow();
    expect(deps.listBases).not.toHaveBeenCalled();
    expect(deps.embedQuery).not.toHaveBeenCalled();
  });

  it("base sem trecho não gasta vetor", async () => {
    const { deps, search } = scenario({ listBases: async () => [base("a", 0)] });

    expect(await search(input)).toEqual({ matches: [], skippedBases: [] });
    expect(deps.embedQuery).not.toHaveBeenCalled();
  });

  it("gera um vetor por modelo distinto, como pergunta e da organização de quem chama", async () => {
    const { deps, search } = scenario({
      listBases: async () => [
        base("a", 10, 1),
        base("b", 10, 2),
        base("c", 10, 3, "alfa:v2"),
      ],
    });

    await search({ ...input, runId: "run" });

    expect(deps.embedQuery.mock.calls.map(([call]) => call.modelRef).sort()).toEqual([
      "alfa:v1",
      "alfa:v2",
    ]);
    expect(deps.embedQuery.mock.calls[0]?.[0]).toMatchObject({
      purpose: "embedding",
      kind: "query",
      values: ["férias"],
      tenantId: "t",
      userId: "u",
      runId: "run",
    });
    const [, query] = deps.nearest.mock.calls[0] ?? [];
    expect(query?.queries.map((item) => [item.modelRef, [...item.baseIds].sort()])).toEqual([
      ["alfa:v2", ["c"]],
      ["alfa:v1", ["a", "b"]],
    ]);
  });
});

describe("falha não é vazio", () => {
  it.each([
    ["AI_PROVIDER_UNAVAILABLE", 502],
    ["AI_KEY_INVALID", 502],
    ["AI_NO_KEY", 503],
    ["AI_BUDGET_REACHED", 503],
    ["AI_TIMEOUT", 503],
    ["AI_ERROR", 503],
  ] as const)("%s vira KNOWLEDGE_SEARCH_FAILED", async (code, status) => {
    const { deps, search } = scenario({
      embedQuery: async () => {
        throw new AiError(code);
      },
    });

    const error = await failure(search(input));

    expect(error).toMatchObject({ code: "KNOWLEDGE_SEARCH_FAILED", status });
    expect(error.details).toEqual({ reason: code });
    expect(deps.nearest).not.toHaveBeenCalled();
  });

  it("modelo desligado no catálogo tem código próprio", async () => {
    const { search } = scenario({
      embedQuery: async () => {
        throw new AiError("AI_NO_MODEL");
      },
    });

    expect(await failure(search(input))).toMatchObject({
      code: "KNOWLEDGE_MODEL_UNAVAILABLE",
      status: 503,
    });
  });

  it("um modelo que falha derruba a busca inteira, sem resultado pela metade", async () => {
    const { deps, search } = scenario({
      listBases: async () => [base("a"), base("c", 10, 1, "alfa:v2")],
      embedQuery: async ({ modelRef }) => {
        if (modelRef === "alfa:v2") throw new AiError("AI_PROVIDER_UNAVAILABLE");
        return { vectors: [VECTOR] };
      },
    });

    await failure(search(input));
    expect(deps.nearest).not.toHaveBeenCalled();
  });

  it("vetor de tamanho errado não chega ao banco", async () => {
    const { deps, search } = scenario({ embedQuery: async () => ({ vectors: [[1, 0]] }) });

    expect(await failure(search(input))).toMatchObject({ code: "KNOWLEDGE_SEARCH_FAILED" });
    expect(deps.nearest).not.toHaveBeenCalled();
  });

  it("erro do banco vira falha sem levar o que veio nele", async () => {
    const { search } = scenario({
      nearest: async () => {
        throw new Error("params: [0.5,0.5] trecho secreto");
      },
    });

    const error = await failure(search(input));

    expect(error).toMatchObject({ code: "KNOWLEDGE_SEARCH_FAILED", status: 503 });
    expect(error.message).not.toContain("secreto");
  });

  it("o log leva o código do Postgres, e nada do que veio no erro", async () => {
    vi.mocked(logError).mockClear();
    const { search } = scenario({
      nearest: async () => {
        throw new Error("params: trecho secreto", {
          cause: Object.assign(new Error("trecho secreto"), { code: "42501" }),
        });
      },
    });

    await failure(search(input));

    const [, logged] = vi.mocked(logError).mock.calls[0] ?? [];
    expect((logged as Error).message).toBe("knowledge.search (Error 42501)");
    expect((logged as Error).cause).toBeUndefined();
  });
});

describe("limiar e tamanho da resposta", () => {
  it("descarta o que passa da distância limite e devolve a relevância", async () => {
    const { search } = scenario({
      nearest: async () => [
        match(0.25, "perto", 3),
        match(SEARCH_MAX_DISTANCE, "no limite"),
        match(SEARCH_MAX_DISTANCE + 0.001, "longe"),
      ],
    });

    const { matches } = await search(input);

    expect(matches.map((item) => item.content)).toEqual(["perto", "no limite"]);
    expect(matches[0]).toEqual({
      content: "perto",
      relevance: 0.75,
      page: 3,
      base: { id: "a", name: "Base a" },
      document: { id: "doc", title: "Documento" },
    });
    expect(matches[1]).not.toHaveProperty("page");
  });

  it("nada dentro do limiar é vazio, sem erro", async () => {
    const { search } = scenario({ nearest: async () => [match(2)] });

    expect(await search(input)).toEqual({ matches: [], skippedBases: [] });
  });

  it("pede 6 trechos por padrão e no máximo 12", async () => {
    const { deps, search } = scenario();

    await search(input);
    await search({ ...input, limit: 50 });
    await search({ ...input, limit: 2 });

    expect(deps.nearest.mock.calls.map((call) => call[1].limit)).toEqual([
      SEARCH_DEFAULT_RESULTS,
      12,
      2,
    ]);
  });

  it("corta o texto no total de caracteres", async () => {
    const { search } = scenario({
      nearest: async () => Array.from({ length: 12 }, () => match(0, "x".repeat(1_600))),
    });

    const { matches } = await search({ ...input, limit: 12 });
    const total = matches.reduce((sum, item) => sum + item.content.length, 0);

    expect(total).toBe(SEARCH_MAX_CHARS);
    expect(matches).toHaveLength(7);
    expect(matches[6]?.content).toHaveLength(SEARCH_MAX_CHARS - 6 * 1_600);
  });
});

describe("teto de trechos por consulta", () => {
  const fifth = SEARCH_MAX_CHUNKS / 5;

  it("fica com as bases atualizadas por último que cabem e diz quais ficaram de fora", async () => {
    const { deps, search } = scenario({
      listBases: async () => [
        base("antiga", fifth, 1),
        base("nova", fifth * 3, 5),
        base("media", fifth * 2, 3),
        base("grande", fifth * 2, 2),
      ],
    });

    const { skippedBases } = await search(input);

    expect(deps.nearest.mock.calls[0]?.[1].queries[0]?.baseIds).toEqual(["nova", "media"]);
    expect(skippedBases).toEqual([
      { id: "grande", name: "Base grande" },
      { id: "antiga", name: "Base antiga" },
    ]);
  });

  it("uma base menor e mais antiga ainda entra se couber", async () => {
    const { deps, search } = scenario({
      listBases: async () => [
        base("nova", fifth * 4, 3),
        base("grande", fifth * 2, 2),
        base("pequena", fifth, 1),
      ],
    });

    const { skippedBases } = await search(input);

    expect(deps.nearest.mock.calls[0]?.[1].queries[0]?.baseIds).toEqual(["nova", "pequena"]);
    expect(skippedBases.map((item) => item.id)).toEqual(["grande"]);
  });

  it("nenhuma cabe: não consulta nem gera vetor, e avisa", async () => {
    const { deps, search } = scenario({
      listBases: async () => [base("enorme", SEARCH_MAX_CHUNKS + 1)],
    });

    const result = await search(input);

    expect(result).toEqual({ matches: [], skippedBases: [{ id: "enorme", name: "Base enorme" }] });
    expect(deps.embedQuery).not.toHaveBeenCalled();
  });
});

describe("troca de modelo no meio", () => {
  it("refaz a busca uma vez, com o modelo de agora", async () => {
    let switched = false;
    const { deps, search } = scenario({
      listBases: async () => [base("a", 10, 0, switched ? "alfa:v2" : "alfa:v1")],
      nearest: async () => {
        if (switched) return [match(0)];
        switched = true;
        throw new ModelSwitched();
      },
    });

    expect((await search(input)).matches).toHaveLength(1);
    expect(deps.embedQuery.mock.calls.map((call) => call[0].modelRef)).toEqual(["alfa:v1", "alfa:v2"]);
  });

  it("virando de novo, é falha e não lista vazia", async () => {
    const { deps, search } = scenario({
      nearest: async () => {
        throw new ModelSwitched();
      },
    });

    expect((await failure(search(input))).code).toBe("KNOWLEDGE_SEARCH_FAILED");
    expect(deps.nearest).toHaveBeenCalledTimes(2);
  });
});
