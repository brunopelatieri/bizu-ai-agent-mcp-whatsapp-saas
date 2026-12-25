import { randomUUID } from "node:crypto";
import postgres from "postgres";
import type { MockEmbeddingModelV4 } from "ai/test";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { api } from "@/api/app";
import { withPlatformData, withPlatformScope, withTenant } from "@/db/rls";
import { aiModel, aiUsage, knowledgeBase, toolCall } from "@/db/schema";
import { resetBudgetCache } from "@/lib/ai/budget";
import { resetCatalogCache } from "@/lib/ai/catalog";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { fakeEmbeddingProvider } from "@/lib/ai/testing";
import { runAs, type ToolPrincipal } from "@/lib/auth/principal";
import { ingestDocument } from "@/lib/knowledge/ingest";
import { type KnowledgeSearchInput, searchKnowledge } from "@/lib/knowledge/search";
import type { KnowledgeSearchResult } from "@/lib/schemas/knowledge";
import { TOOLS } from "@/lib/tools/catalog";
import { textForModel } from "@/lib/tools/outcome";
import { runTool, selectTools } from "@/lib/tools/registry";
import type { DefinedTool, Outcome, ToolAccess } from "@/lib/tools/types";
import { clearAi, currentDefaultModel, overrideEnv } from "./ai-helpers";
import { cleanUpBilling, makePlatformUser } from "./billing-helpers";
import { embeddingModel, knowledgeTenant } from "./knowledge-helpers";
import { applyCookies } from "./security-helpers";
import {
  addMember,
  call,
  cleanUp,
  connectOwner,
  createRole,
  createUser,
  type TestUser,
} from "./tenant-helpers";

/**
 * Isolamento da busca (`spec-seguranca.md`, itens 9 e 28): trecho de outra organização nunca aparece,
 * base fora da lista permitida nunca entra na consulta, documento que não está pronto não aparece e
 * documento com sinal de dado pessoal fica fora da busca externa.
 */

vi.mock("@/lib/knowledge/queue", () => ({ enqueueIngest: vi.fn(async () => {}) }));

/** Um eixo por assunto: mesmo assunto, distância 0; assuntos diferentes, 1. */
const TOPICS = ["férias", "reembolso", "estacionamento", "uniforme"];

function vectorFor(text: string) {
  const vector: number[] = Array.from({ length: 1536 }, () => 0);
  TOPICS.forEach((topic, index) => {
    if (text.toLowerCase().includes(topic)) vector[index] = 1;
  });
  if (!vector.some(Boolean)) vector[1_000] = 1;

  return vector;
}

describe("busca na base de conhecimento", () => {
  let owner: postgres.Sql;
  let previousDefault: string | null;
  let modelRef: string;
  let modelId: string;
  let boss: TestUser;
  let tenantId: string;
  let stranger: TestUser;
  let otherTenantId: string;
  let member: TestUser;
  const restores: Array<() => void> = [];
  /** Muda o que o provedor de mentira faz na próxima chamada. */
  let broken: unknown;
  /** Conexões do runtime com transação aberta vistas enquanto o provedor respondia. */
  let openDuringEmbed: number[] = [];
  /** O que acontece no banco enquanto o provedor responde. */
  let duringEmbed: (() => Promise<void>) | undefined;
  /** Do próprio `bizu_app`: outro papel não enxerga o estado das sessões dele. */
  let probe: postgres.Sql;

  const openTransactions = async () => {
    const [row] = await probe<{ total: number }[]>`
      select count(*)::int as total from pg_stat_activity
      where datname = current_database() and usename = current_user
        and state like 'idle in transaction%'
    `;

    return row?.total ?? 0;
  };
  const provider = fakeEmbeddingProvider(
    { vectors: (values) => values.map(vectorFor), throws: () => broken },
    "alfa",
  );

  beforeAll(async () => {
    owner = connectOwner();
    probe = postgres(process.env.DATABASE_URL ?? "", { max: 1 });
    previousDefault = await currentDefaultModel();
    restores.push(overrideEnv({ AI_OPENROUTER_API_KEY: "chave-de-teste" }));

    const create = provider.createEmbeddingModel;
    provider.createEmbeddingModel = (options) => {
      const model = create(options) as MockEmbeddingModelV4;
      const doEmbed = model.doEmbed;
      model.doEmbed = async (request) => {
        openDuringEmbed.push(await openTransactions());
        await duringEmbed?.();
        return doEmbed(request);
      };

      return model;
    };
    setAiProvidersForTests([provider]);
    const model = await embeddingModel();
    modelRef = model.ref;
    modelId = model.id;

    const mine = await knowledgeTenant(owner, { bases: 30, documents: 100 });
    boss = mine.user;
    tenantId = mine.tenantId;
    member = await createUser(owner);
    await addMember(owner, tenantId, member, "member");
    const theirs = await knowledgeTenant(owner, { bases: 30, documents: 100 });
    stranger = theirs.user;
    otherTenantId = theirs.tenantId;
  });

  afterAll(async () => {
    setAiProvidersForTests(undefined);
    for (const restore of restores.reverse()) restore();
    await clearAi(previousDefault);
    await cleanUpBilling(owner);
    await cleanUp(owner);
    await probe.end();
    await owner.end();
  });

  const get = (path: string, user: TestUser = boss) => call("GET", path, { cookie: user.cookie });
  const post = (path: string, body: unknown, user: TestUser = boss) =>
    call("POST", path, { cookie: user.cookie, body });

  async function newBase(name: string, user = boss, extra: Record<string, unknown> = {}) {
    const response = await post(
      "/api/knowledge/bases",
      { name, embeddingModelRef: modelRef, ...extra },
      user,
    );
    expect(response.status, await response.clone().text()).toBe(201);

    return ((await response.json()) as { base: { id: string } }).base.id;
  }

  async function newText(baseId: string, title: string, text: string, user = boss) {
    const response = await post(`/api/knowledge/bases/${baseId}/documents`, { title, text }, user);
    expect(response.status, await response.clone().text()).toBe(201);
    const { id } = ((await response.json()) as { document: { id: string } }).document;
    await ingestDocument({ tenantId: user === boss ? tenantId : otherTenantId, documentId: id });

    return id;
  }

  function searchUrl(q: string, baseIds: string[] = [], limit?: number) {
    const params = new URLSearchParams({ q });
    for (const id of baseIds) params.append("baseIds", id);
    if (limit !== undefined) params.set("limit", String(limit));

    return `/api/knowledge/search?${params}`;
  }

  async function search(q: string, baseIds: string[] = [], user = boss) {
    const response = await get(searchUrl(q, baseIds, 12), user);
    expect(response.status, await response.clone().text()).toBe(200);

    return (await response.json()) as KnowledgeSearchResult;
  }

  const titles = (result: KnowledgeSearchResult) =>
    result.matches.map((match) => match.document.title).sort();

  const direct = (
    allowedBaseIds: "all" | string[],
    { audience = "internal", baseIds, q = "férias" } = {} as {
      audience?: "internal" | "external";
      baseIds?: string[];
      q?: string;
    },
  ) =>
    searchKnowledge({
      tenantId,
      userId: null,
      query: q,
      allowedBaseIds,
      baseIds,
      audience,
      limit: 12,
    } as KnowledgeSearchInput);

  describe("organizações", () => {
    let mine: string;
    let theirs: string;

    beforeAll(async () => {
      mine = await newBase("Gêmea", boss);
      theirs = await newBase("Gêmea", stranger);
      // O mesmo texto nas duas: o vetor é idêntico.
      await newText(mine, "Minha", "Regra de férias da casa.");
      await newText(theirs, "Alheia", "Regra de férias da casa.", stranger);
    });

    it("cada uma só vê o que é dela, mesmo com vetor idêntico", async () => {
      const result = await search("férias");

      expect(titles(result)).toEqual(["Minha"]);
      expect(result.matches[0]).toMatchObject({
        content: "Regra de férias da casa.",
        relevance: 1,
        base: { id: mine, name: "Gêmea" },
      });
      expect(titles(await search("férias", [], stranger))).toEqual(["Alheia"]);
    });

    it("id de base alheia no pedido não traz nada e não gasta vetor", async () => {
      const before = provider.embeddingCalls.length;

      expect(await search("férias", [theirs])).toEqual({ matches: [], skippedBases: [] });
      expect(provider.embeddingCalls.length).toBe(before);
      expect(titles(await search("férias", [mine, theirs]))).toEqual(["Minha"]);
    });

    it("lista permitida com base alheia também não atravessa", async () => {
      expect((await direct([theirs])).matches).toEqual([]);
      expect((await direct([theirs], { baseIds: [theirs] })).matches).toEqual([]);
    });
  });

  describe("bases permitidas", () => {
    let a: string;
    let b: string;

    beforeAll(async () => {
      a = await newBase("Permitida A");
      b = await newBase("Permitida B");
      await newText(a, "Na A", "reembolso de viagem, texto da A");
      await newText(b, "Na B", "reembolso de viagem, texto da B");
    });

    it("base fora da lista não entra, pedida ou não", async () => {
      const only = await direct([a], { q: "reembolso" });
      expect(only.matches.map((match) => match.base.id)).toEqual([a]);
      expect((await direct([a], { q: "reembolso", baseIds: [b] })).matches).toEqual([]);
    });

    it("lista vazia é nenhuma base, sem chamar o provedor", async () => {
      const before = provider.embeddingCalls.length;

      expect((await direct([], { q: "reembolso" })).matches).toEqual([]);
      expect(provider.embeddingCalls.length).toBe(before);
    });

    it("o pedido escolhe entre as bases da organização", async () => {
      expect(titles(await search("reembolso", [b]))).toEqual(["Na B"]);
      expect(titles(await search("reembolso", [a, b]))).toEqual(["Na A", "Na B"]);
    });
  });

  describe("documentos", () => {
    let base: string;
    let ready: string;
    let processing: string;
    let failed: string;
    let removed: string;

    beforeAll(async () => {
      base = await newBase("Situações");
      ready = await newText(base, "Pronto", "uniforme pronto");
      processing = await newText(base, "Processando", "uniforme em preparo");
      failed = await newText(base, "Falhou", "uniforme com falha");
      removed = await newText(base, "Excluído", "uniforme a excluir");
      // Os trechos ficam: é o filtro da busca que tem de tirar.
      await owner.begin(async (tx) => {
        await tx`select set_config('app.bypass_tenant', 'on', true)`;
        await tx`update knowledge_document set status = 'processing' where id = ${processing}`;
        await tx`update knowledge_document set status = 'failed' where id = ${failed}`;
      });
      expect(
        (await call("DELETE", `/api/knowledge/documents/${removed}`, { cookie: boss.cookie }))
          .status,
      ).toBe(200);
    });

    it("só o documento pronto aparece", async () => {
      expect(ready).toBeTruthy();
      expect(titles(await search("uniforme", [base]))).toEqual(["Pronto"]);
    });

    it("trecho de outro modelo de vetores não é comparado", async () => {
      await owner.begin(async (tx) => {
        await tx`select set_config('app.bypass_tenant', 'on', true)`;
        await tx`update knowledge_chunk set model_ref = 'alfa:antigo' where document_id = ${ready}`;
      });
      try {
        expect((await search("uniforme", [base])).matches).toEqual([]);
      } finally {
        await owner.begin(async (tx) => {
          await tx`select set_config('app.bypass_tenant', 'on', true)`;
          await tx`update knowledge_chunk set model_ref = ${modelRef} where document_id = ${ready}`;
        });
      }
    });
  });

  describe("audiência externa", () => {
    let external: string;
    let internal: string;
    let flagged: string;

    beforeAll(async () => {
      external = await newBase("Atendimento", boss, {
        audience: "external",
        identity: { password: "Senha-forte-123" },
      });
      internal = await newBase("Só equipe");
      await newText(external, "Limpo", "estacionamento sem custo");
      flagged = await newText(external, "Com dado", "estacionamento: fale com a@b.com");
      await newText(internal, "Interno", "estacionamento da diretoria");
    });

    const outside = async () =>
      titles(await direct([external, internal], { audience: "external", q: "estacionamento" }));

    it("a equipe vê o sinalizado; a resposta a clientes, não", async () => {
      expect(titles(await search("estacionamento", [external, internal]))).toEqual([
        "Com dado",
        "Interno",
        "Limpo",
      ]);
      expect(await outside()).toEqual(["Limpo"]);
    });

    it("base que vira interna enquanto o vetor é gerado não chega à consulta", async () => {
      // Pelo `withTenant`: o RLS é forçado, e um `update` sem a organização não muda linha nenhuma.
      const audience = async (value: "internal" | "external") => {
        const changed = await withTenant(tenantId, (tx) =>
          tx.update(knowledgeBase).set({ audience: value }).where(eq(knowledgeBase.id, external)).returning(),
        );
        expect(changed).toHaveLength(1);
      };
      duringEmbed = () => audience("internal");
      try {
        expect(await outside()).toEqual([]);
      } finally {
        duringEmbed = undefined;
        await audience("external");
      }
    });

    it("entra depois da confirmação, um por um", async () => {
      expect((await post(`/api/knowledge/documents/${flagged}/confirm-pii`, {})).status).toBe(200);

      expect(await outside()).toEqual(["Com dado", "Limpo"]);
    });

    it("base que vira interna sai da busca externa na chamada seguinte", async () => {
      expect(
        (
          await call("PATCH", `/api/knowledge/bases/${external}`, {
            cookie: boss.cookie,
            body: { audience: "internal" },
          })
        ).status,
      ).toBe(200);

      expect(await outside()).toEqual([]);
    });
  });

  describe("rota", () => {
    let base: string;

    beforeAll(async () => {
      base = await newBase("Rota");
      await newText(base, "Doc", "férias coletivas em janeiro");
    });

    it("colaborador com knowledge:read busca; a resposta não vai para cache", async () => {
      const response = await get(searchUrl("férias", [base]), member);

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toContain("no-store");
    });

    it("sem sessão é 401 e sem a permissão é 403", async () => {
      expect((await call("GET", searchUrl("férias"))).status).toBe(401);
      const outsider = await createUser(owner);
      await createRole(boss, "so-arquivo", ["file:read"]);
      await addMember(owner, tenantId, outsider, "so-arquivo");

      const response = await get(searchUrl("férias"), outsider);
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "PERMISSION_DENIED" });
    });

    it("com o módulo desligado é 404", async () => {
      const restore = overrideEnv({ KNOWLEDGE_ENABLED: false });
      const response = await get(searchUrl("férias"));
      restore();

      expect(response.status).toBe(404);
    });

    it.each([
      ["sem pergunta", "/api/knowledge/search"],
      ["pergunta em branco", "/api/knowledge/search?q=%20%20"],
      ["pergunta grande demais", `/api/knowledge/search?q=${"a".repeat(501)}`],
      ["base que não é uuid", "/api/knowledge/search?q=a&baseIds=x"],
      ["limite acima do máximo", "/api/knowledge/search?q=a&limit=13"],
    ])("%s é 400", async (_name, path) => {
      expect((await get(path)).status).toBe(400);
    });

    it("aceita a pergunta no tamanho máximo", async () => {
      expect((await get(searchUrl("a".repeat(500), [base]))).status).toBe(200);
    });

    it("plano sem a feature não busca nem gasta vetor", async () => {
      const without = await knowledgeTenant(owner, { features: [] });
      const before = provider.embeddingCalls.length;

      const response = await get(searchUrl("férias"), without.user);

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "KNOWLEDGE_NOT_IN_PLAN" });
      expect(provider.embeddingCalls.length).toBe(before);
    });

    it("em somente leitura não chama o modelo", async () => {
      await owner`update organization set access_mode = 'read_only' where id = ${tenantId}`;
      const before = provider.embeddingCalls.length;

      try {
        const response = await get(searchUrl("férias", [base]));
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "TENANT_READ_ONLY" });
        expect(provider.embeddingCalls.length).toBe(before);
      } finally {
        await owner`update organization set access_mode = 'full' where id = ${tenantId}`;
      }
    });

    it("sessão personificada não chama o modelo", async () => {
      const platform = await makePlatformUser(owner, "platform_owner");
      expect(
        (await call("POST", "/api/tenant/support-grant", { cookie: boss.cookie, body: { hours: 1 } }))
          .status,
      ).toBe(201);
      const entered = await post("/api/admin/impersonate", { userId: boss.id, tenantId }, platform);
      expect(entered.status).toBe(200);
      const cookie = applyCookies(platform.cookie, entered);
      const before = provider.embeddingCalls.length;

      try {
        const response = await call("GET", searchUrl("férias", [base]), { cookie });
        expect(response.status).toBe(403);
        expect(provider.embeddingCalls.length).toBe(before);
      } finally {
        await call("POST", "/api/admin/stop-impersonating", { cookie, body: {} });
      }
    });

    it.each(["cross-site", "same-site"])("navegação vinda de fora (%s) não gasta vetor", async (site) => {
      const before = provider.embeddingCalls.length;
      // Como o navegador numa navegação: cookie, sem `Origin`.
      const response = await api.request(searchUrl("férias", [base]), {
        headers: { Cookie: boss.cookie, "Sec-Fetch-Site": site, "X-Forwarded-For": "10.9.8.7" },
      });

      expect(response.status).toBe(403);
      expect(provider.embeddingCalls.length).toBe(before);
    });

    it("o custo do vetor da pergunta fica na conta da organização, sem o texto", async () => {
      await withPlatformScope("limpeza de teste", (tx) =>
        tx.delete(aiUsage).where(eq(aiUsage.tenantId, tenantId)),
      );

      await search("férias coletivas", [base]);

      const rows = await withPlatformScope("conferência de teste", (tx) =>
        tx.select().from(aiUsage).where(eq(aiUsage.tenantId, tenantId)),
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        purpose: "embedding",
        surface: "app",
        outcome: "ok",
        keyOrigin: "platform",
      });
      expect(rows[0]?.userId).toBeTruthy();
      expect(rows[0]?.costMicroUsd).not.toBeNull();
      expect(JSON.stringify(rows, (_key, value) => String(value))).not.toContain("coletivas");
    });

    it("nenhuma conexão fica presa em transação enquanto o provedor responde", async () => {
      // Controle: a sonda enxerga uma transação aberta de propósito.
      expect(await withTenant(tenantId, () => openTransactions())).toBeGreaterThan(0);
      openDuringEmbed = [];

      await search("férias", [base]);

      expect(openDuringEmbed).toEqual([0]);
    });

    it("provedor fora do ar é falha, e não lista vazia", async () => {
      broken = Object.assign(new Error("upstream"), { statusCode: 503 });
      try {
        const response = await get(searchUrl("férias", [base]));

        expect(response.status).toBe(502);
        expect(await response.json()).toMatchObject({ code: "KNOWLEDGE_SEARCH_FAILED" });
      } finally {
        broken = undefined;
      }
    });

    it("teto do dia estourado é falha, e não lista vazia", async () => {
      const restore = overrideEnv({ AI_DAILY_BUDGET_USD: 0 });
      resetBudgetCache();
      try {
        const response = await get(searchUrl("férias", [base]));

        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({
          code: "KNOWLEDGE_SEARCH_FAILED",
          reason: "AI_BUDGET_REACHED",
        });
      } finally {
        restore();
        resetBudgetCache();
      }
    });

    it("modelo desligado no catálogo é falha com código próprio", async () => {
      const enabled = async (value: boolean) => {
        await withPlatformData((tx) =>
          tx.update(aiModel).set({ enabled: value }).where(eq(aiModel.id, modelId)),
        );
        resetCatalogCache();
      };
      await enabled(false);
      try {
        const response = await get(searchUrl("férias", [base]));

        expect(response.status).toBe(503);
        expect(await response.json()).toMatchObject({ code: "KNOWLEDGE_MODEL_UNAVAILABLE" });
      } finally {
        await enabled(true);
      }
    });

    it("60 buscas por minuto por pessoa", async () => {
      const eager = await createUser(owner);
      await addMember(owner, tenantId, eager, "member");
      const statuses: number[] = [];
      for (let attempt = 0; attempt < 61; attempt += 1) {
        statuses.push((await get(searchUrl("nada", [base]), eager)).status);
      }

      expect(statuses.slice(0, 60).every((status) => status === 200)).toBe(true);
      expect(statuses[60]).toBe(429);
    });
  });

  describe("pelas ferramentas", () => {
    let mine: TestUser;
    let mineId: string;
    let myTenant: string;
    let open: string;
    let closed: string;
    let theirs: string;

    const LIST = "listar_bases_de_conhecimento";
    const SEARCH = "buscar_na_base_de_conhecimento";

    const principalOf = (changes: Partial<ToolPrincipal> = {}): ToolPrincipal => {
      const id = randomUUID();
      return {
        via: "mcp",
        viaId: id,
        budgetKey: id,
        userId: mineId,
        scope: "tenant",
        tenantId: myTenant,
        ...changes,
      };
    };
    const accessOf = (changes: Partial<ToolAccess> = {}): ToolAccess => ({
      role: "owner",
      tenantName: "",
      permissions: ["knowledge:read"],
      locks: { write: false, configure: false, delete: false },
      sets: ["basico", "conhecimento"],
      ...changes,
    });
    const agentRun = (
      knowledgeBaseIds: string[],
      audience: "internal" | "external" = "internal",
    ): Partial<ToolPrincipal> => ({
      via: "agent",
      run: { runId: randomUUID(), rootRunId: randomUUID(), knowledgeBaseIds, audience },
    });

    const toolNamed = (name: string) => TOOLS.find((tool) => tool.name === name) as DefinedTool;
    const use = (
      name: string,
      args: Record<string, unknown> = {},
      principal: Partial<ToolPrincipal> = {},
      access: Partial<ToolAccess> = {},
    ) => runTool(toolNamed(name), args, { principal: principalOf(principal), access: accessOf(access) });

    type Excerpt = { numero: number; texto: string; fonte?: Record<string, unknown> };
    const contentOf = (outcome: Outcome) => {
      expect(outcome.kind, textForModel(outcome)).toBe("ok");
      const data = (outcome as { data: Record<string, unknown> }).data;
      return data as {
        third_party_content: { trechos: Excerpt[]; bases_nao_lidas?: unknown };
        como_citar?: string;
      };
    };
    const excerpts = (outcome: Outcome) => contentOf(outcome).third_party_content.trechos;
    const listedIds = (outcome: Outcome) => {
      expect(outcome.kind, textForModel(outcome)).toBe("ok");
      return (outcome as { data: { itens: { id: string }[] } }).data.itens.map(({ id }) => id).sort();
    };

    beforeAll(async () => {
      const world = await knowledgeTenant(owner, { bases: 10, documents: 20 });
      mine = world.user;
      mineId = world.actor.userId;
      myTenant = world.tenantId;
      open = await newBase("Aberta a clientes", mine, {
        audience: "external",
        identity: { password: "Senha-forte-123" },
      });
      closed = await newBase("Interna da casa", mine);
      theirs = await newBase("De outra organização", stranger);
      for (const [base, title, text] of [
        [open, "Política pública", "férias coletivas avisadas aos clientes"],
        [closed, "Ata reservada", "férias da diretoria"],
      ] as const) {
        const response = await post(`/api/knowledge/bases/${base}/documents`, { title, text }, mine);
        const { id } = ((await response.json()) as { document: { id: string } }).document;
        await ingestDocument({ tenantId: myTenant, documentId: id });
      }
      await newText(theirs, "Segredo alheio", "férias do concorrente", stranger);
    });

    it("lista só as bases da organização: id, nome e descrição", async () => {
      const outcome = await use(LIST);

      expect(listedIds(outcome)).toEqual([open, closed].sort());
      const { itens } = (outcome as { data: { itens: object[] } }).data;
      expect(Object.keys(itens[0] ?? {}).sort()).toEqual(["descricao", "id", "nome"]);
    });

    it("busca com número e fonte, em conteúdo de terceiros", async () => {
      const outcome = await use(SEARCH, { consulta: "férias" });
      const found = excerpts(outcome);

      expect(found.map(({ numero }) => numero)).toEqual([1, 2]);
      expect(found.map(({ fonte }) => fonte?.documento).sort()).toEqual([
        "Ata reservada",
        "Política pública",
      ]);
      expect(found[0]?.fonte).toMatchObject({ base_id: expect.any(String), documento_id: expect.any(String) });
      expect(contentOf(outcome).como_citar).toContain("[1]");
      expect(textForModel(outcome)).not.toContain("concorrente");
    });

    it("base_id escolhe entre as permitidas", async () => {
      const found = excerpts(await use(SEARCH, { consulta: "férias", base_id: closed }));

      expect(found.map(({ fonte }) => fonte?.base_id)).toEqual([closed]);
    });

    it("base de outra organização é recusada, sem gastar vetor", async () => {
      const before = provider.embeddingCalls.length;

      const outcome = await use(SEARCH, { consulta: "férias", base_id: theirs });

      expect(outcome).toMatchObject({ kind: "error", code: "nao_encontrado" });
      expect(textForModel(outcome)).not.toContain("outra organização");
      expect(provider.embeddingCalls.length).toBe(before);
    });

    it("principal de outra organização não lê esta", async () => {
      const outcome = await use(SEARCH, { consulta: "férias" }, { tenantId });

      expect(outcome).toMatchObject({ kind: "refused" });
    });

    it.each([LIST, SEARCH])("agente sem execução é recusado: %s", async (name) => {
      const before = provider.embeddingCalls.length;

      const outcome = await use(name, name === SEARCH ? { consulta: "férias" } : {}, { via: "agent" });

      expect(outcome).toMatchObject({ kind: "refused", code: "sem_permissao" });
      expect(provider.embeddingCalls.length).toBe(before);
    });

    it("execução sem base nenhuma é nenhuma base, sem chamar o provedor", async () => {
      const before = provider.embeddingCalls.length;

      expect(listedIds(await use(LIST, {}, agentRun([])))).toEqual([]);
      expect(excerpts(await use(SEARCH, { consulta: "férias" }, agentRun([])))).toEqual([]);
      expect(provider.embeddingCalls.length).toBe(before);
    });

    it("com execução, só as bases da versão, listadas, buscadas ou pedidas", async () => {
      const run = agentRun([closed, theirs]);

      expect(listedIds(await use(LIST, {}, run))).toEqual([closed]);
      const found = excerpts(await use(SEARCH, { consulta: "férias" }, run));
      expect(found.map(({ fonte }) => fonte?.base_id)).toEqual([closed]);
      for (const base of [open, theirs]) {
        const outcome = await use(SEARCH, { consulta: "férias", base_id: base }, run);
        expect(outcome).toMatchObject({ kind: "error", code: "nao_encontrado" });
      }
    });

    it("a execução vale também no assistente de chat", async () => {
      const run = { ...agentRun([open]), via: "assistant" as const };

      expect(listedIds(await use(LIST, {}, run))).toEqual([open]);
    });

    it("resposta externa: só bases externas, sem nome, título nem fonte", async () => {
      const external = agentRun([open, closed], "external");
      const outcome = await use(SEARCH, { consulta: "férias" }, external, { audience: "external" });

      expect(excerpts(outcome)).toEqual([
        { numero: 1, texto: "férias coletivas avisadas aos clientes" },
      ]);
      const sent = textForModel(outcome);
      for (const hidden of ["Aberta a clientes", "Política pública", "diretoria", open]) {
        expect(sent).not.toContain(hidden);
      }
      expect(contentOf(outcome).como_citar).toBeUndefined();

      const asked = await use(SEARCH, { consulta: "férias", base_id: closed }, external, {
        audience: "external",
      });
      expect(asked).toMatchObject({ code: "nao_encontrado" });
    });

    it("em conversa externa só a busca aparece", () => {
      const names = selectTools(TOOLS, accessOf({ audience: "external" })).map(({ name }) => name);

      expect(names).toEqual([SEARCH]);
    });

    it("acesso externo sem execução externa não lê nada", async () => {
      const before = provider.embeddingCalls.length;

      for (const principal of [{}, agentRun([open, closed])]) {
        const outcome = await use(SEARCH, { consulta: "férias" }, principal, { audience: "external" });
        expect(outcome).toMatchObject({ kind: "refused", code: "sem_permissao" });
      }
      expect(provider.embeddingCalls.length).toBe(before);
    });

    it("audiência desconhecida na execução vale como externa", async () => {
      const outcome = await use(SEARCH, { consulta: "férias" }, agentRun([open, closed], "x" as never));

      expect(excerpts(outcome)).toEqual([
        { numero: 1, texto: "férias coletivas avisadas aos clientes" },
      ]);
    });

    it("o gasto e a chamada ficam na execução, sem o texto", async () => {
      const run = agentRun([closed]);
      const runId = run.run?.runId ?? "";

      await use(SEARCH, { consulta: "férias secretas" }, run);

      const usage = await withPlatformScope("conferência de teste", (tx) =>
        tx.select().from(aiUsage).where(eq(aiUsage.runId, runId)),
      );
      expect(usage).toHaveLength(1);
      expect(usage[0]).toMatchObject({ tenantId: myTenant, userId: mineId, purpose: "embedding" });
      const calls = await withTenant(myTenant, (tx) =>
        tx.select().from(toolCall).where(eq(toolCall.runId, runId)),
      );
      expect(calls).toMatchObject([{ tool: SEARCH, via: "agent", outcome: "ok" }]);
      expect(JSON.stringify([usage, calls], (_key, value) => String(value))).not.toContain("secretas");
    });

    it("plano sem a feature recusa a busca sem gastar vetor", async () => {
      const without = await knowledgeTenant(owner, { features: [] });
      const before = provider.embeddingCalls.length;

      const outcome = await use(
        SEARCH,
        { consulta: "férias" },
        { userId: without.actor.userId, tenantId: without.tenantId },
      );

      expect(outcome).toMatchObject({ kind: "refused", code: "limite_do_plano" });
      expect(provider.embeddingCalls.length).toBe(before);
    });

    it("somente leitura vale pela ferramenta", async () => {
      await owner`update organization set access_mode = 'read_only' where id = ${myTenant}`;
      const before = provider.embeddingCalls.length;

      try {
        const outcome = await use(SEARCH, { consulta: "férias" });
        expect(outcome).toMatchObject({ kind: "refused", code: "organizacao_bloqueada" });
        expect(provider.embeddingCalls.length).toBe(before);
      } finally {
        await owner`update organization set access_mode = 'full' where id = ${myTenant}`;
      }
    });

    it.each([LIST, SEARCH])("organização suspensa recusa: %s", async (name) => {
      await owner`update organization set status = 'suspended' where id = ${myTenant}`;

      try {
        const outcome = await use(name, name === SEARCH ? { consulta: "férias" } : {});
        expect(outcome).toMatchObject({ kind: "refused", code: "organizacao_bloqueada" });
      } finally {
        await owner`update organization set status = 'active' where id = ${myTenant}`;
      }
    });

    it("sem a permissão, a rota recusa mesmo que o acesso diga que tem", async () => {
      const outsider = await createUser(owner);
      await createRole(mine, "so-arquivo", ["file:read"]);
      await addMember(owner, myTenant, outsider, "so-arquivo");
      const [row] = await owner<{ id: string }[]>`select id from "user" where email = ${outsider.email}`;

      const outcome = await use(SEARCH, { consulta: "férias" }, { userId: row?.id ?? "" });

      expect(outcome).toMatchObject({ kind: "refused", code: "sem_permissao" });
    });

    it("falha do provedor é erro, nunca lista vazia", async () => {
      broken = Object.assign(new Error("upstream"), { statusCode: 503 });
      try {
        const outcome = await use(SEARCH, { consulta: "férias" });

        expect(outcome).toMatchObject({ kind: "error", code: "erro_interno" });
        expect(textForModel(outcome)).not.toContain("trechos");
      } finally {
        broken = undefined;
      }
    });

    it("o limite por minuto da pessoa vale pela ferramenta, em qualquer conexão", async () => {
      const eager = await createUser(owner);
      await addMember(owner, myTenant, eager, "member");
      const [row] = await owner<{ id: string }[]>`select id from "user" where email = ${eager.email}`;
      const codes: (string | undefined)[] = [];

      for (let attempt = 0; attempt < 61; attempt += 1) {
        const outcome = await use(SEARCH, { consulta: "nada" }, { userId: row?.id ?? "" });
        codes.push(outcome.kind === "ok" ? undefined : outcome.code);
      }

      expect(codes.slice(0, 60).every((code) => code === undefined)).toBe(true);
      expect(codes[60]).toBe("limite_de_chamadas");
    });

    it("o principal só ganhou a busca: mudar a base continua recusado", async () => {
      const response = await runAs(principalOf(), () =>
        api.request("/api/knowledge/bases", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Pela ferramenta", embeddingModelRef: modelRef }),
        }),
      );

      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({ code: "ASSISTANT_NOT_ALLOWED" });
    });
  });
});
