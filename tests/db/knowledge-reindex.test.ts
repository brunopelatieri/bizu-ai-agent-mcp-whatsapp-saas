import { and, eq } from "drizzle-orm";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { withPlatformData, withPlatformScope } from "@/db/rls";
import { aiModel, aiUsage, auditLog } from "@/db/schema";
import { resetBudgetCache } from "@/lib/ai/budget";
import { resetCatalogCache } from "@/lib/ai/catalog";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { type FakeEmbeddingScript, fakeEmbeddingProvider, providerError } from "@/lib/ai/testing";
import { createBase, deleteBase } from "@/lib/knowledge/base-store";
import { createTextDocument, deleteDocument } from "@/lib/knowledge/document-store";
import { ingestDocument } from "@/lib/knowledge/ingest";
import {
  cancelReindex,
  reindexBase,
  reindexOverview,
  startReindex,
  sweepReindexing,
} from "@/lib/knowledge/reindex";
import { searchKnowledge } from "@/lib/knowledge/search";
import { assertRoute } from "@/lib/tools/routes";
import { clearAi, currentDefaultModel, overrideEnv } from "./ai-helpers";
import { cleanUpBilling } from "./billing-helpers";
import {
  baseOf,
  chunksOf,
  documentOf,
  embeddingModel,
  knowledgeTenant,
} from "./knowledge-helpers";
import { addMember, call, cleanUp, connectOwner, createUser } from "./tenant-helpers";

/** KB3: a troca do modelo de vetores de uma base (`knowledge.reindex`). */

const queue = vi.hoisted(() => ({
  enqueueIngest: vi.fn(async () => {}),
  enqueueReindex: vi.fn(async () => {}),
}));
vi.mock("@/lib/knowledge/queue", () => queue);
const logError = vi.hoisted(() => vi.fn());
vi.mock("@/api/log", async (original) => ({ ...(await original<object>()), logError }));

const script: FakeEmbeddingScript = {};
const provider = fakeEmbeddingProvider(script, "alfa");

/** O primeiro número separa os vetores de antes e de depois da troca. */
const vectorsStarting = (first: number) => (values: string[], dimensions: number) =>
  values.map(() => [first, ...Array.from({ length: dimensions - 1 }, () => 0.5)]);
const OLD = 0.5;
const NEW = 0.25;

/** Mais de 128 trechos: dois lotes de troca. */
const huge = Array.from(
  { length: 1_500 },
  (_, index) => `Regra ${index}: ${"trocas em trinta dias. ".repeat(6)}`,
).join("\n\n");

describe("base de conhecimento: troca do modelo de vetores", () => {
  let owner: postgres.Sql;
  let previousDefault: string | null;
  let from: { id: string; ref: string };
  let to: { id: string; ref: string };
  const restores: Array<() => void> = [];

  const modelIdOf = (ref: string) => ref.slice("alfa:".length);
  const callsTo = (ref: string) =>
    provider.embeddingCalls.filter((item) => item.modelId === modelIdOf(ref));

  beforeAll(async () => {
    owner = connectOwner();
    previousDefault = await currentDefaultModel();
    restores.push(overrideEnv({ AI_OPENROUTER_API_KEY: "chave-de-teste" }));
    setAiProvidersForTests([provider]);
    from = await embeddingModel();
    to = await embeddingModel();
  });

  beforeEach(() => {
    script.vectors = vectorsStarting(OLD);
  });

  afterEach(async () => {
    for (const key of Object.keys(script)) delete script[key as keyof typeof script];
    provider.embeddingCalls.length = 0;
    resetBudgetCache();
    queue.enqueueIngest.mockClear();
    queue.enqueueReindex.mockClear();
    logError.mockClear();
    await setEnabled(from.id, true);
    await setEnabled(to.id, true);
  });

  afterAll(async () => {
    setAiProvidersForTests(undefined);
    for (const restore of restores.reverse()) restore();
    await clearAi(previousDefault);
    await cleanUpBilling(owner);
    await cleanUp(owner);
    await owner.end();
  });

  async function setEnabled(id: string, enabled: boolean) {
    await withPlatformData((tx) => tx.update(aiModel).set({ enabled }).where(eq(aiModel.id, id)));
    resetCatalogCache();
  }

  async function setup() {
    const tenant = await knowledgeTenant(owner);
    const base = await createBase(
      tenant.tenantId,
      { name: "Políticas", description: "", audience: "internal", embeddingModelRef: from.ref },
      tenant.actor,
    );

    return { ...tenant, baseId: base.id };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  async function ready(context: Setup, text: string, title = "Documento") {
    const document = await createTextDocument(
      context.tenantId,
      context.baseId,
      { title, text },
      context.actor,
    );
    await ingestDocument({ tenantId: context.tenantId, documentId: document.id });

    return document.id;
  }

  const start = ({ tenantId, baseId, actor }: Setup, ref = to.ref) =>
    startReindex(tenantId, baseId, ref, actor);

  const run = ({ tenantId, baseId }: Setup, lastAttempt = false) =>
    reindexBase({ tenantId, baseId }, { lastAttempt });

  const search = ({ tenantId }: Setup) =>
    searchKnowledge({
      tenantId,
      userId: null,
      query: "trocas",
      audience: "internal",
      allowedBaseIds: "all",
    });

  /** O estado de cada trecho do documento: o modelo, o primeiro número e o do vetor novo. */
  const vectorsOf = async ({ tenantId }: Setup, documentId: string) =>
    (await chunksOf(tenantId, documentId)).map((chunk) => ({
      model: chunk.modelRef,
      first: chunk.embedding[0],
      next: chunk.embeddingNext?.[0] ?? null,
    }));

  const distinct = async (context: Setup, documentId: string) => [
    ...new Set((await vectorsOf(context, documentId)).map((item) => JSON.stringify(item))),
  ];

  const state = (model: string, first: number, next: number | null) =>
    JSON.stringify({ model, first, next });

  const actions = async ({ tenantId }: Setup) =>
    (
      await withPlatformScope("teste", (tx) =>
        tx
          .select({ action: auditLog.action })
          .from(auditLog)
          .where(and(eq(auditLog.tenantId, tenantId), eq(auditLog.targetType, "knowledge_base")))
          .orderBy(auditLog.createdAt),
      )
    )
      .map((row) => row.action)
      .filter((action) => action.startsWith("knowledge.reindex"));

  /** Uma vez só, na primeira chamada ao modelo `ref`. */
  function onFirstCall(ref: string, fn: () => unknown) {
    let done = false;
    script.onCall = async () => {
      if (done || provider.embeddingCalls.at(-1)?.modelId !== modelIdOf(ref)) return;
      done = true;
      await fn();
    };
  }

  it("troca numa virada: vetor novo, modelo novo, base pronta e custo na organização", async () => {
    const context = await setup();
    const documentId = await ready(context, "Trocas em trinta dias.");

    await start(context);
    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({
      status: "reindexing",
      embeddingModelRef: from.ref,
      embeddingNextModelRef: to.ref,
    });
    expect(queue.enqueueReindex).toHaveBeenCalledWith(context.tenantId, context.baseId);

    script.vectors = vectorsStarting(NEW);
    await run(context);

    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({
      status: "ready",
      embeddingModelRef: to.ref,
      embeddingNextModelRef: null,
    });
    expect(await distinct(context, documentId)).toEqual([state(to.ref, NEW, null)]);
    expect(await actions(context)).toEqual(["knowledge.reindex_started", "knowledge.reindexed"]);

    const usage = await withPlatformScope("teste", (tx) =>
      tx
        .select()
        .from(aiUsage)
        .where(
          and(eq(aiUsage.tenantId, context.tenantId), eq(aiUsage.modelId, modelIdOf(to.ref))),
        ),
    );
    expect(usage).toEqual([
      expect.objectContaining({ purpose: "embedding", surface: "job", userId: null, outcome: "ok" }),
    ]);
    expect(Number(usage[0]?.costMicroUsd)).toBeGreaterThan(0);

    // Rodar de novo não faz nada.
    provider.embeddingCalls.length = 0;
    await run(context);
    expect(provider.embeddingCalls).toEqual([]);
    expect(await reindexOverview(context.tenantId, context.baseId)).toMatchObject({
      status: "ready",
      lastRun: { outcome: "done", reason: null },
    });
  });

  it("teto do dia no meio: espera, a busca segue no modelo antigo e a retomada faz só o resto", async () => {
    const context = await setup();
    const documentId = await ready(context, huge);
    const total = (await chunksOf(context.tenantId, documentId)).length;
    expect(total).toBeGreaterThan(128);
    await start(context);

    let restore = () => {};
    script.vectors = vectorsStarting(NEW);
    onFirstCall(to.ref, () => {
      restore = overrideEnv({ AI_DAILY_BUDGET_USD: 0 });
    });
    await run(context);
    restore();

    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({ status: "reindexing" });
    expect(await reindexOverview(context.tenantId, context.baseId)).toMatchObject({
      status: "reindexing",
      chunks: total,
      done: 128,
      nextModel: { ref: to.ref },
    });

    // Busca durante a troca: pergunta e resposta no modelo antigo.
    provider.embeddingCalls.length = 0;
    script.vectors = vectorsStarting(OLD);
    expect((await search(context)).matches.length).toBeGreaterThan(0);
    expect(callsTo(to.ref)).toEqual([]);
    expect(callsTo(from.ref)).toHaveLength(1);

    queue.enqueueReindex.mockClear();
    await sweepReindexing();
    expect(queue.enqueueReindex).toHaveBeenCalledWith(context.tenantId, context.baseId);

    provider.embeddingCalls.length = 0;
    script.vectors = vectorsStarting(NEW);
    await run(context);

    expect(callsTo(to.ref).flatMap((item) => item.values)).toHaveLength(total - 128);
    expect(await distinct(context, documentId)).toEqual([state(to.ref, NEW, null)]);

    provider.embeddingCalls.length = 0;
    expect((await search(context)).matches.length).toBeGreaterThan(0);
    expect(callsTo(to.ref)).toHaveLength(1);
  });

  it("documento que entra durante a troca ganha os dois vetores", async () => {
    const context = await setup();
    await ready(context, "Primeiro documento.");
    await start(context);

    const documentId = await ready(context, "Entrou no meio da troca.", "Novo");

    expect(await distinct(context, documentId)).toEqual([state(from.ref, OLD, OLD)]);
    expect(callsTo(from.ref).length).toBeGreaterThan(0);
    expect(callsTo(to.ref)).toHaveLength(1);
    await run(context);
    expect(await distinct(context, documentId)).toEqual([state(to.ref, OLD, null)]);
  });

  it("sem o segundo vetor o documento entra assim mesmo, e a troca o completa", async () => {
    const context = await setup();
    await start(context);
    script.throws = (callNumber) =>
      provider.embeddingCalls[callNumber - 1]?.modelId === modelIdOf(to.ref)
        ? providerError(503)
        : undefined;
    queue.enqueueReindex.mockClear();

    const documentId = await ready(context, "Só com o vetor antigo.");

    expect(await documentOf(context.tenantId, documentId)).toMatchObject({ status: "ready" });
    expect(await distinct(context, documentId)).toEqual([state(from.ref, OLD, null)]);
    expect(queue.enqueueReindex).toHaveBeenCalledWith(context.tenantId, context.baseId);
    delete script.throws;
    await run(context);
    expect(await distinct(context, documentId)).toEqual([state(to.ref, OLD, null)]);
  });

  it("virada no meio de uma preparação não grava vetor antigo com o modelo novo", async () => {
    const context = await setup();
    await ready(context, "Já estava na base.");
    const document = await createTextDocument(
      context.tenantId,
      context.baseId,
      { title: "Meio", text: "Preparado enquanto a base troca." },
      context.actor,
    );
    provider.embeddingCalls.length = 0;
    // A troca começa e termina enquanto o vetor antigo deste documento está no provedor.
    onFirstCall(from.ref, async () => {
      await start(context);
      script.vectors = vectorsStarting(NEW);
      await run(context);
    });

    await ingestDocument({ tenantId: context.tenantId, documentId: document.id });

    expect(await distinct(context, document.id)).toEqual([state(to.ref, NEW, null)]);
    expect(await documentOf(context.tenantId, document.id)).toMatchObject({ status: "ready" });
  });

  it("virada no meio de uma busca refaz a busca, em vez de devolver vazio", async () => {
    const context = await setup();
    await ready(context, "Trocas em trinta dias.");
    await start(context);
    provider.embeddingCalls.length = 0;
    onFirstCall(from.ref, () => run(context));

    const result = await search(context);

    expect(result.matches).toHaveLength(1);
    expect(callsTo(from.ref)).toHaveLength(1);
    // Um para preparar o trecho, outro para a pergunta refeita.
    expect(callsTo(to.ref)).toHaveLength(2);
  });

  it("cancelar deixa a base como estava, sem vetor novo sobrando", async () => {
    const context = await setup();
    const documentId = await ready(context, huge);
    const before = await chunksOf(context.tenantId, documentId);
    await start(context);
    script.vectors = vectorsStarting(NEW);
    // No meio do segundo lote: o primeiro já está gravado, e o segundo não pode gravar.
    let calls = 0;
    script.onCall = async () => {
      calls += 1;
      if (calls === 3) await cancelReindex(context.tenantId, context.baseId, context.actor);
    };

    await run(context);

    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({
      status: "ready",
      embeddingModelRef: from.ref,
      embeddingNextModelRef: null,
      chunks: before.length,
    });
    expect(await distinct(context, documentId)).toEqual([state(from.ref, OLD, null)]);
    expect((await chunksOf(context.tenantId, documentId)).map((chunk) => chunk.id)).toEqual(
      before.map((chunk) => chunk.id),
    );
    expect(await actions(context)).toEqual([
      "knowledge.reindex_started",
      "knowledge.reindex_cancelled",
    ]);
    delete script.onCall;
    provider.embeddingCalls.length = 0;
    await run(context);
    expect(provider.embeddingCalls).toEqual([]);
    await expect(
      cancelReindex(context.tenantId, context.baseId, context.actor),
    ).rejects.toMatchObject({ code: "KNOWLEDGE_NOT_REINDEXING" });
    // Cancelar não devolve a troca do dia.
    await expect(start(context)).rejects.toMatchObject({ code: "KNOWLEDGE_REINDEX_LIMIT" });
    expect((await reindexOverview(context.tenantId, context.baseId)).availableAt).not.toBeNull();
  });

  it("excluir documento ou base no meio da troca não deixa trecho", async () => {
    const context = await setup();
    const documentId = await ready(context, "Vai ser apagado.");
    const other = await ready(context, "Fica na base.", "Fica");
    await start(context);
    onFirstCall(to.ref, () => deleteDocument(context.tenantId, documentId, context.actor));

    await run(context);

    expect(await chunksOf(context.tenantId, documentId)).toEqual([]);
    expect(await distinct(context, other)).toEqual([state(to.ref, OLD, null)]);

    const second = await setup();
    const gone = await ready(second, "A base toda sai.");
    await start(second);
    onFirstCall(to.ref, () => deleteBase(second.tenantId, second.baseId, second.actor));
    await run(second);
    expect(await chunksOf(second.tenantId, gone)).toEqual([]);
    expect(await baseOf(second.tenantId, second.baseId)).toBeUndefined();
  });

  it("duas trocas ao mesmo tempo: só uma começa", async () => {
    const context = await setup();

    const results = await Promise.allSettled([start(context), start(context)]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "KNOWLEDGE_REINDEXING" },
    });
    expect(await actions(context)).toEqual(["knowledge.reindex_started"]);
    expect(queue.enqueueReindex).toHaveBeenCalledTimes(1);
  });

  it("modelo desligado: não começa, e desligado no meio desfaz a troca com o aviso", async () => {
    const context = await setup();
    const documentId = await ready(context, "Trocas em trinta dias.");
    await expect(start(context, from.ref)).rejects.toMatchObject({ code: "KNOWLEDGE_SAME_MODEL" });
    await setEnabled(to.id, false);
    await expect(start(context)).rejects.toMatchObject({ code: "KNOWLEDGE_MODEL_INVALID" });

    await setEnabled(to.id, true);
    await start(context);
    await setEnabled(to.id, false);
    await run(context);

    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({
      status: "ready",
      embeddingModelRef: from.ref,
      embeddingNextModelRef: null,
    });
    expect(await distinct(context, documentId)).toEqual([state(from.ref, OLD, null)]);
    expect(await reindexOverview(context.tenantId, context.baseId)).toMatchObject({
      lastRun: { outcome: "failed", reason: "AI_NO_MODEL" },
    });
  });

  it("sem lote a preparar, a virada ainda recusa o modelo desligado", async () => {
    const context = await setup();
    await start(context);
    await setEnabled(to.id, false);

    await run(context);

    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({
      status: "ready",
      embeddingModelRef: from.ref,
      embeddingNextModelRef: null,
    });
  });

  it("modelo antigo desligado: a troca resolve, e o documento novo espera por ela", async () => {
    const context = await setup();
    await ready(context, "Trocas em trinta dias.");
    await setEnabled(from.id, false);
    await expect(search(context)).rejects.toMatchObject({ code: "KNOWLEDGE_MODEL_UNAVAILABLE" });
    await start(context);

    const documentId = await ready(context, "Chegou sem modelo antigo.", "Novo");

    expect(await documentOf(context.tenantId, documentId)).toMatchObject({
      status: "pending",
      errorCode: null,
    });
    await run(context);
    await ingestDocument({ tenantId: context.tenantId, documentId });
    expect(await distinct(context, documentId)).toEqual([state(to.ref, OLD, null)]);
    expect((await search(context)).matches.length).toBeGreaterThan(0);
  });

  it("falha passageira repete; na última, a base volta a como estava", async () => {
    const context = await setup();
    const documentId = await ready(context, "SEGREDO-DO-DOCUMENTO em trinta dias.");
    await start(context);
    script.throws = () => providerError(503, "SEGREDO-DO-PROVEDOR", "SEGREDO-DO-PROVEDOR");

    const error = await run(context).then(
      () => null,
      (thrown: Error) => thrown,
    );

    expect(error).toBeInstanceOf(Error);
    expect(`${error?.message} ${error?.stack} ${JSON.stringify(error)}`).not.toContain("SEGREDO");
    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({ status: "reindexing" });

    await expect(run(context, true)).rejects.toBeInstanceOf(Error);
    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({
      status: "ready",
      embeddingNextModelRef: null,
    });
    expect(await distinct(context, documentId)).toEqual([state(from.ref, OLD, null)]);
    expect(await actions(context)).toEqual([
      "knowledge.reindex_started",
      "knowledge.reindex_failed",
    ]);
  });

  it("somente leitura ou plano sem a base: a troca espera, sem chamar o provedor", async () => {
    const context = await setup();
    await ready(context, "Trocas em trinta dias.");
    await start(context);
    provider.embeddingCalls.length = 0;

    await owner`update organization set access_mode = 'read_only' where id = ${context.tenantId}`;
    await run(context);
    await owner`update organization set access_mode = 'full' where id = ${context.tenantId}`;

    expect(provider.embeddingCalls).toEqual([]);
    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({ status: "reindexing" });
    await run(context);
    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({ status: "ready" });
  });

  it("organização não troca, cancela nem vê a base de outra", async () => {
    const mine = await setup();
    const other = await setup();
    const documentId = await ready(mine, "Só minha.");
    await start(mine);
    provider.embeddingCalls.length = 0;

    await expect(start({ ...other, baseId: mine.baseId })).rejects.toMatchObject({ status: 404 });
    await expect(
      cancelReindex(other.tenantId, mine.baseId, other.actor),
    ).rejects.toMatchObject({ status: 404 });
    await expect(reindexOverview(other.tenantId, mine.baseId)).rejects.toMatchObject({
      status: 404,
    });
    await reindexBase({ tenantId: other.tenantId, baseId: mine.baseId });

    expect(provider.embeddingCalls).toEqual([]);
    expect(await distinct(mine, documentId)).toEqual([state(from.ref, OLD, null)]);
    expect(await baseOf(mine.tenantId, mine.baseId)).toMatchObject({ status: "reindexing" });
  });

  it("rotas: quem gere inicia, acompanha e cancela; colaborador, outra origem e corpo ruim não", async () => {
    const context = await setup();
    const member = await createUser(owner);
    await addMember(owner, context.tenantId, member, "member");
    const path = `/api/knowledge/bases/${context.baseId}/reindex`;
    const { cookie } = context.user;
    const body = { modelRef: to.ref };

    expect((await call("POST", path, { cookie: member.cookie, body })).status).toBe(403);
    expect((await call("GET", path, { cookie: member.cookie })).status).toBe(403);
    expect(
      (await call("POST", path, { cookie, body, origin: "https://outro.exemplo" })).status,
    ).toBe(403);
    expect((await call("POST", path, { cookie, body: { modelRef: "" } })).status).toBe(400);
    expect((await call("POST", `${path}/cancel`, { cookie, body: {} })).status).toBe(409);

    const before = await call("GET", path, { cookie });
    expect(before.status).toBe(200);
    expect(before.headers.get("cache-control")).toContain("no-store");
    const overview = (await before.json()) as { options: Array<{ ref: string; costUsd: number }> };
    expect(overview.options.map((option) => option.ref)).toContain(to.ref);
    expect(overview.options.map((option) => option.ref)).not.toContain(from.ref);

    const started = await call("POST", path, { cookie, body });
    expect(started.status, await started.clone().text()).toBe(202);
    expect(await started.json()).toMatchObject({ status: "reindexing" });
    const cancelled = await call("POST", `${path}/cancel`, { cookie, body: {} });
    expect(await cancelled.json()).toMatchObject({ status: "ready" });

    await owner`update organization set access_mode = 'read_only' where id = ${context.tenantId}`;
    const refused = await call("POST", path, { cookie, body });
    await owner`update organization set access_mode = 'full' where id = ${context.tenantId}`;
    expect(await refused.json()).toMatchObject({ code: "TENANT_READ_ONLY" });

    const restore = overrideEnv({ KNOWLEDGE_ENABLED: false });
    const off = await call("GET", path, { cookie });
    restore();
    expect(off.status).toBe(404);
  });

  it("nenhuma rota da troca pode virar ferramenta", () => {
    for (const [method, path] of [
      ["GET", "/api/knowledge/bases/:id/reindex"],
      ["POST", "/api/knowledge/bases/:id/reindex"],
      ["POST", "/api/knowledge/bases/:id/reindex/cancel"],
    ] as const) {
      expect(() => assertRoute({ method, path, params: { id: "uuid" } }, "tenant")).toThrow();
    }
  });
});
