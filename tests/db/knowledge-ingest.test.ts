import { and, eq } from "drizzle-orm";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { withPlatformScope } from "@/db/rls";
import { aiUsage, auditLog, file, knowledgeDocument } from "@/db/schema";
import { resetBudgetCache } from "@/lib/ai/budget";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { fakeEmbeddingProvider, providerError } from "@/lib/ai/testing";
import { createBase, deleteBase, updateBase } from "@/lib/knowledge/base-store";
import { findInBase } from "@/lib/knowledge/chunk-store";
import {
  confirmPii,
  createFileDocument,
  createTextDocument,
  deleteDocument,
  getDocument,
  retryDocument,
} from "@/lib/knowledge/document-store";
import { ingestDocument, MAX_INGEST_ATTEMPTS, sweepPending } from "@/lib/knowledge/ingest";
import { DAILY_DOCUMENT_LIMIT } from "@/lib/knowledge/limits";
import { clearAi, currentDefaultModel, overrideEnv } from "./ai-helpers";
import { cleanUpBilling } from "./billing-helpers";
import {
  baseOf,
  chunksOf,
  documentOf,
  embeddingModel,
  knowledgeTenant,
} from "./knowledge-helpers";
import { cleanUp, connectOwner } from "./tenant-helpers";

/** `knowledge.ingest` e as travas de quem cria base e documento. */

const enqueued = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("@/lib/knowledge/queue", () => ({ enqueueIngest: enqueued }));
const logError = vi.hoisted(() => vi.fn());
vi.mock("@/api/log", async (original) => ({ ...(await original<object>()), logError }));

/** O que o provedor de mentira faz nesta rodada. */
const script: Parameters<typeof fakeEmbeddingProvider>[0] = {};
const provider = fakeEmbeddingProvider(script, "alfa");

const long = (label: string) =>
  Array.from({ length: 40 }, (_, index) => `${label} ${index}: ${"trocas em 30 dias. ".repeat(8)}`).join(
    "\n\n",
  );

describe("base de conhecimento: ingestão", () => {
  let owner: postgres.Sql;
  let previousDefault: string | null;
  let modelRef: string;
  const restores: Array<() => void> = [];

  beforeAll(async () => {
    owner = connectOwner();
    previousDefault = await currentDefaultModel();
    restores.push(overrideEnv({ AI_OPENROUTER_API_KEY: "chave-de-teste" }));
    setAiProvidersForTests([provider]);
    modelRef = (await embeddingModel()).ref;
  });

  afterEach(() => {
    for (const key of Object.keys(script)) delete script[key as keyof typeof script];
    provider.embeddingCalls.length = 0;
    resetBudgetCache();
    logError.mockClear();
  });

  afterAll(async () => {
    setAiProvidersForTests(undefined);
    for (const restore of restores.reverse()) restore();
    await clearAi(previousDefault);
    await cleanUpBilling(owner);
    await cleanUp(owner);
    await owner.end();
  });

  async function setup(limits: Parameters<typeof knowledgeTenant>[1] = {}) {
    const tenant = await knowledgeTenant(owner, limits);
    const base = await createBase(
      tenant.tenantId,
      { name: "Políticas", description: "", audience: "internal", embeddingModelRef: modelRef },
      tenant.actor,
    );

    return { ...tenant, baseId: base.id };
  }

  type Setup = Awaited<ReturnType<typeof setup>>;

  const add = ({ tenantId, baseId, actor }: Setup, text: string, title = "Documento") =>
    createTextDocument(tenantId, baseId, { title, text }, actor);

  const ingest = (tenantId: string, documentId: string, lastAttempt = false) =>
    ingestDocument({ tenantId, documentId }, { lastAttempt });

  it("prepara o texto: trechos com vetor, contadores, uso medido e sinais de dado pessoal", async () => {
    const context = await setup();
    const { tenantId, baseId, actor } = context;
    const document = await add(context, `${long("regra")}\n\nCPF 529.982.247-25`);
    expect(document.status).toBe("pending");
    expect(enqueued).toHaveBeenCalledWith(tenantId, document.id);

    await ingest(tenantId, document.id);

    const stored = await documentOf(tenantId, document.id);
    const chunks = await chunksOf(tenantId, document.id);
    expect(stored).toMatchObject({ status: "ready", errorCode: null, piiFlags: ["cpf"] });
    expect(chunks.length).toBeGreaterThan(1);
    expect(stored?.chunks).toBe(chunks.length);
    expect(stored?.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(chunks.every((chunk) => chunk.modelRef === modelRef && chunk.embedding.length === 1536)).toBe(true);
    expect(await baseOf(tenantId, baseId)).toMatchObject({
      documents: 1,
      chunks: chunks.length,
      chars: stored?.chars,
    });
    const usage = await withPlatformScope("teste", (tx) =>
      tx.select().from(aiUsage).where(eq(aiUsage.tenantId, tenantId)),
    );
    expect(usage).toEqual([
      expect.objectContaining({ purpose: "embedding", surface: "job", userId: actor.userId, outcome: "ok" }),
    ]);
  });

  it("rodar de novo não refaz nada", async () => {
    const context = await setup();
    const document = await add(context, long("a"));
    await ingest(context.tenantId, document.id);
    const before = await chunksOf(context.tenantId, document.id);
    provider.embeddingCalls.length = 0;

    await ingest(context.tenantId, document.id);

    expect(provider.embeddingCalls).toEqual([]);
    expect((await chunksOf(context.tenantId, document.id)).map((chunk) => chunk.id)).toEqual(
      before.map((chunk) => chunk.id),
    );
  });

  it("documento repetido na mesma base é recusado, sem gastar vetores", async () => {
    const context = await setup();
    const first = await add(context, long("igual"));
    await ingest(context.tenantId, first.id);
    provider.embeddingCalls.length = 0;
    const second = await add(context, `${long("igual")}\n\n`, "Cópia");

    await ingest(context.tenantId, second.id);

    expect(await documentOf(context.tenantId, second.id)).toMatchObject({
      status: "failed",
      errorCode: "DUPLICATE",
    });
    expect(provider.embeddingCalls).toEqual([]);
    expect(await chunksOf(context.tenantId, second.id)).toEqual([]);
  });

  it("base cheia não recebe o documento", async () => {
    const context = await setup();
    const restore = overrideEnv({ KNOWLEDGE_MAX_CHUNKS_PER_BASE: 1 });
    const document = await add(context, long("grande"));

    await ingest(context.tenantId, document.id);
    restore();

    expect(await documentOf(context.tenantId, document.id)).toMatchObject({
      status: "failed",
      errorCode: "BASE_FULL",
    });
    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({ chunks: 0 });
  });

  it("falha passageira do provedor tenta de novo; na última, o documento falha", async () => {
    const context = await setup();
    const document = await add(context, "SEGREDO-DO-DOCUMENTO em 30 dias.");
    script.throws = () => providerError(503, "SEGREDO-DO-PROVEDOR", "SEGREDO-DO-PROVEDOR");

    const first = await ingest(context.tenantId, document.id).then(
      () => null,
      (error: Error) => error,
    );

    expect(first).toBeInstanceOf(Error);
    expect(`${first?.message} ${first?.stack} ${JSON.stringify(first)}`).not.toContain("SEGREDO");
    expect(await documentOf(context.tenantId, document.id)).toMatchObject({ status: "processing" });

    await expect(ingest(context.tenantId, document.id, true)).rejects.toBeInstanceOf(Error);
    expect(await documentOf(context.tenantId, document.id)).toMatchObject({
      status: "failed",
      errorCode: "EMBEDDING_FAILED",
    });

    // Tentar de novo zera o erro e a preparação passa.
    delete script.throws;
    await retryDocument(context.tenantId, document.id, context.actor);
    await ingest(context.tenantId, document.id);
    expect(await documentOf(context.tenantId, document.id)).toMatchObject({
      status: "ready",
      errorCode: null,
    });
  });

  it("teto do dia deixa o documento esperando, sem erro, e a varredura o devolve à fila", async () => {
    const context = await setup();
    const document = await add(context, "Espera a janela.");
    const restore = overrideEnv({ AI_DAILY_BUDGET_USD: 0 });

    await ingest(context.tenantId, document.id);
    restore();

    expect(await documentOf(context.tenantId, document.id)).toMatchObject({
      status: "pending",
      errorCode: null,
    });
    expect(provider.embeddingCalls).toEqual([]);

    await owner.begin(async (tx) => {
      await tx`select set_config('app.bypass_tenant', 'on', true)`;
      await tx`update knowledge_document set created_at = now() - interval '1 hour', attempted_at = now() - interval '1 hour' where id = ${document.id}`;
    });
    enqueued.mockClear();
    await sweepPending();
    expect(enqueued).toHaveBeenCalledWith(context.tenantId, document.id);
  });

  it("modelo desligado no catálogo falha sem tentar de novo", async () => {
    const context = await setup();
    const document = await add(context, "Sem modelo.");
    const other = await embeddingModel({ enabled: false });
    await owner.begin(async (tx) => {
      await tx`select set_config('app.bypass_tenant', 'on', true)`;
      await tx`update knowledge_base set embedding_model_ref = ${other.ref} where id = ${context.baseId}`;
    });

    await ingest(context.tenantId, document.id);

    expect(await documentOf(context.tenantId, document.id)).toMatchObject({
      status: "failed",
      errorCode: "EMBEDDING_FAILED",
    });
  });

  it("documento apagado durante a preparação não deixa trecho", async () => {
    const context = await setup();
    const document = await add(context, long("apagado"));
    script.delayMs = 150;

    const running = ingest(context.tenantId, document.id);
    await new Promise((resolve) => setTimeout(resolve, 60));
    await deleteDocument(context.tenantId, document.id, context.actor);
    await running;

    expect(await chunksOf(context.tenantId, document.id)).toEqual([]);
    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({ documents: 0, chunks: 0 });
  });

  it("arquivo: prepara o que está no armazenamento e apaga tudo com o documento", async () => {
    const context = await setup();
    const document = await createFileDocument(
      context.tenantId,
      context.baseId,
      { title: "Tabela", name: "precos.csv", mime: "text/csv", content: Buffer.from("item;valor\ncorte;50\n") },
      context.actor,
    );

    await ingest(context.tenantId, document.id);

    expect((await chunksOf(context.tenantId, document.id))[0]).toMatchObject({
      content: "item;valor\ncorte;50",
      meta: { position: 0, row: 1 },
    });
    await deleteDocument(context.tenantId, document.id, context.actor);
    const files = await withPlatformScope("teste", (tx) =>
      tx.select().from(file).where(eq(file.tenantId, context.tenantId)),
    );
    expect(files).toEqual([]);
    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({ documents: 0, chunks: 0, chars: 0 });
  });

  it("arquivo sem texto é NO_TEXT, e tipo que a base não lê é recusado na entrada", async () => {
    const context = await setup();
    const blank = await createFileDocument(
      context.tenantId,
      context.baseId,
      { title: "Vazio", name: "v.txt", mime: "text/plain", content: Buffer.from("   \n\n") },
      context.actor,
    );

    await ingest(context.tenantId, blank.id);

    expect(await documentOf(context.tenantId, blank.id)).toMatchObject({ errorCode: "NO_TEXT" });
    await expect(
      createFileDocument(
        context.tenantId,
        context.baseId,
        { title: "Foto", name: "f.png", mime: "image/png", content: Buffer.from([0x89, 0x50, 0x4e, 0x47]) },
        context.actor,
      ),
    ).rejects.toMatchObject({ code: "UNSUPPORTED_FILE_TYPE" });
  });

  it("apagar a base leva documentos, trechos e arquivos", async () => {
    const context = await setup();
    const document = await createFileDocument(
      context.tenantId,
      context.baseId,
      { title: "T", name: "t.txt", mime: "text/plain", content: Buffer.from("conteúdo") },
      context.actor,
    );
    await ingest(context.tenantId, document.id);

    await deleteBase(context.tenantId, context.baseId, context.actor);

    const [documents, files] = await withPlatformScope("teste", (tx) =>
      Promise.all([
        tx.select().from(knowledgeDocument).where(eq(knowledgeDocument.tenantId, context.tenantId)),
        tx.select().from(file).where(eq(file.tenantId, context.tenantId)),
      ]),
    );
    expect([documents, files]).toEqual([[], []]);
    expect(await chunksOf(context.tenantId, document.id)).toEqual([]);
  });

  it("limite de bases e de documentos do plano, mesmo com pedidos juntos; ausente é zero", async () => {
    const tenant = await knowledgeTenant(owner, { bases: 2, documents: 2 });
    const create = (name: string) =>
      createBase(
        tenant.tenantId,
        { name, description: "", audience: "internal", embeddingModelRef: modelRef },
        tenant.actor,
      );

    const bases = await Promise.allSettled(["a", "b", "c", "d"].map(create));
    expect(bases.filter((result) => result.status === "fulfilled")).toHaveLength(2);
    expect(bases.find((result) => result.status === "rejected")).toMatchObject({
      reason: { code: "PLAN_LIMIT_REACHED" },
    });

    const first = bases.find((result) => result.status === "fulfilled");
    const baseId = first?.status === "fulfilled" ? first.value.id : "";
    const documents = await Promise.allSettled(
      ["1", "2", "3", "4"].map((title) =>
        createTextDocument(tenant.tenantId, baseId, { title, text: `texto ${title}` }, tenant.actor),
      ),
    );
    expect(documents.filter((result) => result.status === "fulfilled")).toHaveLength(2);

    const none = await knowledgeTenant(owner, { bases: 0, documents: 0 });
    await expect(
      createBase(
        none.tenantId,
        { name: "x", description: "", audience: "internal", embeddingModelRef: modelRef },
        none.actor,
      ),
    ).rejects.toMatchObject({ code: "PLAN_LIMIT_REACHED" });
    const unlisted = await knowledgeTenant(owner, { features: [] });
    await expect(
      createBase(
        unlisted.tenantId,
        { name: "x", description: "", audience: "internal", embeddingModelRef: modelRef },
        unlisted.actor,
      ),
    ).rejects.toMatchObject({ code: "KNOWLEDGE_NOT_IN_PLAN" });
  });

  it("limite de documentos preparados por dia conta o que foi apagado", async () => {
    const context = await setup();
    const document = await add(context, "um");
    await owner.begin(async (tx) => {
      await tx`select set_config('app.bypass_tenant', 'on', true)`;
      await tx`
        insert into audit_log (tenant_id, actor_type, actor_id, action, metadata)
        select ${context.tenantId}, 'user', ${context.actor.userId}, 'knowledge.document_added', '{}'
        from generate_series(1, ${DAILY_DOCUMENT_LIMIT - 1})
      `;
    });

    await deleteDocument(context.tenantId, document.id, context.actor);

    await expect(add(context, "dois")).rejects.toMatchObject({ code: "KNOWLEDGE_DAILY_LIMIT" });
    const added = await withPlatformScope("teste", (tx) =>
      tx
        .select()
        .from(auditLog)
        .where(and(eq(auditLog.tenantId, context.tenantId), eq(auditLog.action, "knowledge.document_added"))),
    );
    expect(added).toHaveLength(DAILY_DOCUMENT_LIMIT);
  });

  it("documento que derruba o job em todas as tentativas vira falha, sem gastar vetores", async () => {
    const context = await setup();
    const document = await add(context, "Derruba o processo.");
    // Como fica quem caiu no meio: `processing`, sem nenhum `catch` ter rodado.
    await owner.begin(async (tx) => {
      await tx`select set_config('app.bypass_tenant', 'on', true)`;
      await tx`update knowledge_document set status = 'processing', attempts = ${MAX_INGEST_ATTEMPTS} where id = ${document.id}`;
    });

    await ingest(context.tenantId, document.id);

    expect(await documentOf(context.tenantId, document.id)).toMatchObject({
      status: "failed",
      errorCode: "EXTRACT_FAILED",
    });
    expect(provider.embeddingCalls).toEqual([]);

    await retryDocument(context.tenantId, document.id, context.actor);
    await ingest(context.tenantId, document.id);
    expect(await documentOf(context.tenantId, document.id)).toMatchObject({ status: "ready" });
  });

  it("quem não pode andar vai para o fim da fila da varredura", async () => {
    const context = await setup();
    const document = await add(context, "Sem a feature.");
    await owner.begin(async (tx) => {
      await tx`select set_config('app.bypass_tenant', 'on', true)`;
      await tx`update knowledge_document set created_at = now() - interval '1 day' where id = ${document.id}`;
    });
    const restore = overrideEnv({ AI_DAILY_BUDGET_USD: 0 });
    await ingest(context.tenantId, document.id);
    restore();

    enqueued.mockClear();
    await sweepPending();

    expect(enqueued).not.toHaveBeenCalledWith(context.tenantId, document.id);
    expect(await documentOf(context.tenantId, document.id)).toMatchObject({ attempts: 0 });
  });

  it("procura de titular alcança o texto digitado de documento que falhou", async () => {
    const context = await setup();
    const document = await add(context, "Titular: Joana Prado.", "Ficha");
    const restore = overrideEnv({ KNOWLEDGE_MAX_CHUNKS_PER_BASE: 0 });
    await ingest(context.tenantId, document.id);
    restore();

    expect(await documentOf(context.tenantId, document.id)).toMatchObject({ errorCode: "BASE_FULL" });
    expect(await findInBase(context.tenantId, context.baseId, "joana prado")).toEqual([
      expect.objectContaining({ documentId: document.id, seq: null }),
    ]);
  });

  it("sinal de dado pessoal é visto no JSON decodificado, como o trecho o guarda", async () => {
    const context = await setup();
    const document = await createFileDocument(
      context.tenantId,
      context.baseId,
      {
        title: "Fornecedor",
        name: "f.json",
        mime: "application/json",
        content: Buffer.from(String.raw`{"cnpj":"11.222.333\/0001-81"}`),
      },
      context.actor,
    );

    await ingest(context.tenantId, document.id);

    expect(await documentOf(context.tenantId, document.id)).toMatchObject({ piiFlags: ["cnpj"] });
  });

  it("abrir a base a clientes exige a identidade confirmada, conferida com a linha travada", async () => {
    const context = await setup();

    await expect(
      updateBase(context.tenantId, context.baseId, { audience: "external" }, context.actor),
    ).rejects.toMatchObject({ code: "IDENTITY_REQUIRED" });
    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({ audience: "internal" });

    await updateBase(context.tenantId, context.baseId, { audience: "external" }, context.actor, {
      identityConfirmed: true,
    });
    // Já externa: repetir o valor não pede nada.
    await updateBase(context.tenantId, context.baseId, { audience: "external" }, context.actor);
    expect(await baseOf(context.tenantId, context.baseId)).toMatchObject({ audience: "external" });
  });

  it("outra organização não lê, não apaga nem escreve na base", async () => {
    const mine = await setup();
    const other = await setup();
    const document = await add(mine, "Só meu: preço 123.");
    await ingest(mine.tenantId, document.id);

    for (const attempt of [
      () => getDocument(other.tenantId, document.id),
      () => deleteDocument(other.tenantId, document.id, other.actor),
      () => retryDocument(other.tenantId, document.id, other.actor),
      () => confirmPii(other.tenantId, document.id, other.actor),
      () => createTextDocument(other.tenantId, mine.baseId, { title: "x", text: "x" }, other.actor),
      () => findInBase(other.tenantId, mine.baseId, "preço"),
    ]) {
      await expect(attempt()).rejects.toMatchObject({ status: 404 });
    }
    await ingest(other.tenantId, document.id);
    expect(await chunksOf(other.tenantId, document.id)).toEqual([]);
    expect(await chunksOf(mine.tenantId, document.id)).toHaveLength(1);
  });

  it("procura exata de um titular acha o texto, sem tratar % e _ como curinga", async () => {
    const context = await setup();
    const document = await add(context, "Contato: Maria Silva, cliente 100% fiel.", "Ficha");
    await ingest(context.tenantId, document.id);

    expect(await findInBase(context.tenantId, context.baseId, "maria silva")).toEqual([
      expect.objectContaining({ documentId: document.id, title: "Ficha" }),
    ]);
    expect(await findInBase(context.tenantId, context.baseId, "100%")).toHaveLength(1);
    expect(await findInBase(context.tenantId, context.baseId, "M_ria")).toEqual([]);
  });

  it("confirmação de dado pessoal só vale em documento pronto e sinalizado", async () => {
    const context = await setup();
    const clean = await add(context, "Nada pessoal.");
    const flagged = await add(context, "Fale com a@b.com.");
    await expect(confirmPii(context.tenantId, flagged.id, context.actor)).rejects.toMatchObject({
      status: 409,
    });
    await ingest(context.tenantId, clean.id);
    await ingest(context.tenantId, flagged.id);

    await expect(confirmPii(context.tenantId, clean.id, context.actor)).rejects.toMatchObject({
      status: 409,
    });
    await confirmPii(context.tenantId, flagged.id, context.actor);

    expect(await documentOf(context.tenantId, flagged.id)).toMatchObject({
      piiConfirmedBy: context.actor.userId,
    });
  });
});
