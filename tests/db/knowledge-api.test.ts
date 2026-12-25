import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { fakeEmbeddingProvider } from "@/lib/ai/testing";
import { ingestDocument } from "@/lib/knowledge/ingest";
import { clearAi, currentDefaultModel, overrideEnv } from "./ai-helpers";
import { cleanUpBilling, makePlatformUser } from "./billing-helpers";
import { embeddingModel, knowledgeTenant } from "./knowledge-helpers";
import { applyCookies } from "./security-helpers";
import {
  addMember,
  call,
  callForm,
  cleanUp,
  connectOwner,
  createRole,
  createUser,
  type TestUser,
} from "./tenant-helpers";

/** `/api/knowledge/*`: permissões, isolamento, upload, leitura do original e modos do plano. */

vi.mock("@/lib/knowledge/queue", () => ({ enqueueIngest: vi.fn(async () => {}) }));

const PASSWORD = "Senha-forte-123";
const identity = { password: PASSWORD };

describe("API da base de conhecimento", () => {
  let owner: postgres.Sql;
  let previousDefault: string | null;
  let modelRef: string;
  let boss: TestUser;
  let tenantId: string;
  let member: TestUser;
  let stranger: TestUser;
  const restores: Array<() => void> = [];

  beforeAll(async () => {
    owner = connectOwner();
    previousDefault = await currentDefaultModel();
    restores.push(overrideEnv({ AI_OPENROUTER_API_KEY: "chave-de-teste" }));
    setAiProvidersForTests([fakeEmbeddingProvider({}, "alfa")]);
    modelRef = (await embeddingModel()).ref;

    const mine = await knowledgeTenant(owner, { bases: 20 });
    boss = mine.user;
    tenantId = mine.tenantId;
    member = await createUser(owner);
    await addMember(owner, tenantId, member, "member");
    stranger = (await knowledgeTenant(owner)).user;
  });

  afterAll(async () => {
    setAiProvidersForTests(undefined);
    for (const restore of restores.reverse()) restore();
    await clearAi(previousDefault);
    await cleanUpBilling(owner);
    await cleanUp(owner);
    await owner.end();
  });

  const post = (path: string, body: unknown, user: TestUser = boss) =>
    call("POST", path, { cookie: user.cookie, body });
  const get = (path: string, user: TestUser = boss) => call("GET", path, { cookie: user.cookie });
  const patch = (path: string, body: unknown, user: TestUser = boss) =>
    call("PATCH", path, { cookie: user.cookie, body });
  const remove = (path: string, user: TestUser = boss) =>
    call("DELETE", path, { cookie: user.cookie });

  async function newBase(name: string, extra: Record<string, unknown> = {}) {
    const response = await post("/api/knowledge/bases", {
      name,
      embeddingModelRef: modelRef,
      ...extra,
    });
    expect(response.status, await response.clone().text()).toBe(201);

    return ((await response.json()) as { base: { id: string } }).base.id;
  }

  async function newText(baseId: string, title: string, text: string) {
    const response = await post(`/api/knowledge/bases/${baseId}/documents`, { title, text });
    expect(response.status, await response.clone().text()).toBe(201);

    return ((await response.json()) as { document: { id: string } }).document.id;
  }

  const upload = (baseId: string, name: string, type: string, content: BlobPart) => {
    const form = new FormData();
    form.set("file", new File([content], name, { type }));

    return callForm("POST", `/api/knowledge/bases/${baseId}/documents`, {
      cookie: boss.cookie,
      form,
    });
  };

  it("com o módulo desligado, tudo é 404", async () => {
    const restore = overrideEnv({ KNOWLEDGE_ENABLED: false });
    const responses = await Promise.all([
      get("/api/knowledge/bases"),
      post("/api/knowledge/bases", { name: "x", embeddingModelRef: modelRef }),
      get("/api/knowledge/options"),
    ]);
    const me = (await (await get("/api/me")).json()) as { knowledge?: boolean };
    restore();

    expect(responses.map((response) => response.status)).toEqual([404, 404, 404]);
    expect(me.knowledge).toBeUndefined();
    expect(await (await get("/api/me")).json()).toMatchObject({ knowledge: true });
  });

  it("sem sessão não abre", async () => {
    expect((await call("GET", "/api/knowledge/bases")).status).toBe(401);
  });

  it("colaborador lê e não gere", async () => {
    const baseId = await newBase("Permissões");
    const documentId = await newText(baseId, "Doc", "conteúdo");

    expect((await get("/api/knowledge/bases", member)).status).toBe(200);
    expect((await get(`/api/knowledge/bases/${baseId}`, member)).status).toBe(200);
    expect((await get(`/api/knowledge/bases/${baseId}/documents`, member)).status).toBe(200);
    expect((await get(`/api/knowledge/documents/${documentId}`, member)).status).toBe(200);
    expect((await get(`/api/knowledge/documents/${documentId}/file`, member)).status).toBe(200);

    for (const response of [
      await post("/api/knowledge/bases", { name: "n", embeddingModelRef: modelRef }, member),
      await patch(`/api/knowledge/bases/${baseId}`, { name: "n" }, member),
      await remove(`/api/knowledge/bases/${baseId}`, member),
      await post(`/api/knowledge/bases/${baseId}/documents`, { title: "t", text: "t" }, member),
      await post(`/api/knowledge/documents/${documentId}/retry`, {}, member),
      await post(`/api/knowledge/documents/${documentId}/confirm-pii`, {}, member),
      await remove(`/api/knowledge/documents/${documentId}`, member),
      await post(`/api/knowledge/bases/${baseId}/find`, { text: "conteúdo" }, member),
      await get("/api/knowledge/options", member),
    ]) {
      expect(response.status).toBe(403);
    }
  });

  it("outra organização recebe 404 em tudo", async () => {
    const baseId = await newBase("Só minha");
    const documentId = await newText(baseId, "Doc", "segredo");

    for (const response of [
      await get(`/api/knowledge/bases/${baseId}`, stranger),
      await get(`/api/knowledge/bases/${baseId}/documents`, stranger),
      await get(`/api/knowledge/documents/${documentId}`, stranger),
      await get(`/api/knowledge/documents/${documentId}/file`, stranger),
      await patch(`/api/knowledge/bases/${baseId}`, { name: "meu" }, stranger),
      await remove(`/api/knowledge/bases/${baseId}`, stranger),
      await post(`/api/knowledge/bases/${baseId}/documents`, { title: "t", text: "t" }, stranger),
      await post(`/api/knowledge/bases/${baseId}/find`, { text: "segredo" }, stranger),
      await remove(`/api/knowledge/documents/${documentId}`, stranger),
    ]) {
      expect(response.status).toBe(404);
    }
    expect((await get("/api/knowledge/bases/nao-e-uuid")).status).toBe(404);
  });

  it("base que responde a clientes pede a senha, ao criar e ao mudar", async () => {
    const refused = await post("/api/knowledge/bases", {
      name: "Externa sem senha",
      audience: "external",
      embeddingModelRef: modelRef,
    });
    expect(refused.status).toBe(403);
    const baseId = await newBase("Interna");

    expect((await patch(`/api/knowledge/bases/${baseId}`, { audience: "external" })).status).toBe(403);
    expect(
      (
        await patch(`/api/knowledge/bases/${baseId}`, {
          audience: "external",
          identity: { password: "errada-12345" },
        })
      ).status,
    ).toBe(403);
    expect(await (await get(`/api/knowledge/bases/${baseId}`)).json()).toMatchObject({
      base: { audience: "internal" },
    });

    const flagged = await newText(baseId, "Contato", "Fale com a@b.com.");
    await ingestDocument({ tenantId, documentId: flagged });
    const changed = await patch(`/api/knowledge/bases/${baseId}`, { audience: "external", identity });

    expect(changed.status).toBe(200);
    expect(await changed.json()).toMatchObject({
      base: { audience: "external" },
      flaggedDocuments: [{ id: flagged, title: "Contato" }],
    });
    // Voltar a interna não pede senha.
    expect((await patch(`/api/knowledge/bases/${baseId}`, { audience: "internal" })).status).toBe(200);
  });

  it("o corpo não escolhe organização, modelo na edição nem campos a mais", async () => {
    const baseId = await newBase("Estrita");

    expect((await patch(`/api/knowledge/bases/${baseId}`, { embeddingModelRef: modelRef })).status).toBe(400);
    expect((await patch(`/api/knowledge/bases/${baseId}`, { tenantId: "outro" })).status).toBe(400);
    expect(
      (await post("/api/knowledge/bases", { name: "m", embeddingModelRef: "alfa:nao-existe" })).status,
    ).toBe(400);
  });

  it("PATCH sem nenhum campo devolve a base como está", async () => {
    const baseId = await newBase("Sem mudança");

    const response = await patch(`/api/knowledge/bases/${baseId}`, {});

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ base: { name: "Sem mudança" } });
  });

  it("aceita os quatro tipos e recusa o resto, inclusive o que mente o tipo", async () => {
    const baseId = await newBase("Arquivos");

    expect((await upload(baseId, "a.txt", "text/plain", "texto")).status).toBe(201);
    expect((await upload(baseId, "a.csv", "text/csv", "a;b")).status).toBe(201);
    expect((await upload(baseId, "a.json", "application/json", "{}")).status).toBe(201);
    // O Windows com Excel informa o CSV como planilha.
    expect((await upload(baseId, "b.csv", "application/vnd.ms-excel", "a;b")).status).toBe(201);
    expect((await upload(baseId, "b.json", "", "{}")).status).toBe(201);
    // Markdown entra como texto, com o tipo que o navegador informar.
    expect((await upload(baseId, "guia.md", "text/markdown", "# Guia")).status).toBe(201);
    expect((await upload(baseId, "a.png", "image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).status).toBe(415);
    expect((await upload(baseId, "a.exe", "application/octet-stream", "MZ")).status).toBe(415);
    // Binário declarado como PDF: a assinatura não bate.
    expect((await upload(baseId, "a.pdf", "application/pdf", "isto não é um PDF")).status).toBe(415);
    const empty = await upload(baseId, "vazio.txt", "text/plain", "");
    expect(empty.status).toBe(400);
  });

  it("o arquivo da base não sai nem some pela rota genérica de arquivos", async () => {
    const baseId = await newBase("Privado");
    const response = await upload(baseId, "a.txt", "text/plain", "só pela base");
    const { document } = (await response.json()) as { document: { id: string } };
    const [row] = await owner.begin(async (tx) => {
      await tx`select set_config('app.bypass_tenant', 'on', true)`;
      return tx<{ file_id: string }[]>`select file_id from knowledge_document where id = ${document.id}`;
    });
    const fileId = row?.file_id ?? "";

    expect((await get(`/api/files/${fileId}`)).status).toBe(404);
    expect((await remove(`/api/files/${fileId}`)).status).toBe(404);
    const form = new FormData();
    form.set("file", new File(["x"], "x.txt", { type: "text/plain" }));
    form.set("ownerType", "knowledge_document");
    form.set("ownerId", document.id);
    expect((await callForm("POST", "/api/files", { cookie: boss.cookie, form })).status).toBe(400);

    // Papel personalizado com `file:*` e sem `knowledge:read` não lê a base por nenhum caminho.
    const files = await createUser(owner);
    await createRole(boss, "so-arquivos", ["file:read", "file:delete"]);
    await addMember(owner, tenantId, files, "so-arquivos");
    expect((await get(`/api/knowledge/documents/${document.id}/file`, files)).status).toBe(403);

    const original = await get(`/api/knowledge/documents/${document.id}/file`);
    expect(original.status).toBe(200);
    expect(await original.text()).toBe("só pela base");
    expect(original.headers.get("content-disposition")).toContain("attachment");
    expect(original.headers.get("x-content-type-options")).toBe("nosniff");
    expect(original.headers.get("cache-control")).toContain("no-store");
  });

  it("em somente leitura, só apagar documento continua aberto", async () => {
    const baseId = await newBase("Atraso");
    const documentId = await newText(baseId, "Doc", "texto");
    await owner`update organization set access_mode = 'read_only' where id = ${tenantId}`;

    try {
      expect((await get(`/api/knowledge/documents/${documentId}`)).status).toBe(200);
      for (const response of [
        await post("/api/knowledge/bases", { name: "n", embeddingModelRef: modelRef }),
        await post(`/api/knowledge/bases/${baseId}/documents`, { title: "t", text: "t" }),
        await remove(`/api/knowledge/bases/${baseId}`),
      ]) {
        expect(response.status).toBe(403);
        expect(await response.json()).toMatchObject({ code: "TENANT_READ_ONLY" });
      }
      expect((await remove(`/api/knowledge/documents/${documentId}`)).status).toBe(200);
    } finally {
      await owner`update organization set access_mode = 'full' where id = ${tenantId}`;
    }
  });

  it("sessão personificada não muda nada nem procura dado de titular", async () => {
    const baseId = await newBase("Suporte");
    const documentId = await newText(baseId, "Doc", "texto");
    const platform = await makePlatformUser(owner, "platform_owner");
    expect(
      (await call("POST", "/api/tenant/support-grant", { cookie: boss.cookie, body: { hours: 1 } }))
        .status,
    ).toBe(201);
    const entered = await post("/api/admin/impersonate", { userId: boss.id, tenantId }, platform);
    expect(entered.status).toBe(200);
    const cookie = applyCookies(platform.cookie, entered);

    try {
      for (const [method, path, body] of [
        ["POST", "/api/knowledge/bases", { name: "n", embeddingModelRef: modelRef }],
        ["PATCH", `/api/knowledge/bases/${baseId}`, { name: "n" }],
        ["DELETE", `/api/knowledge/bases/${baseId}`, undefined],
        ["POST", `/api/knowledge/bases/${baseId}/documents`, { title: "t", text: "t" }],
        ["POST", `/api/knowledge/bases/${baseId}/find`, { text: "texto" }],
        ["POST", `/api/knowledge/documents/${documentId}/retry`, {}],
        ["POST", `/api/knowledge/documents/${documentId}/confirm-pii`, {}],
        ["DELETE", `/api/knowledge/documents/${documentId}`, undefined],
      ] as const) {
        const response = await call(method, path, { cookie, body });
        expect(response.status, `${method} ${path}`).toBe(403);
      }
    } finally {
      await call("POST", "/api/admin/stop-impersonating", { cookie, body: {} });
    }
  });

  it("a procura de um titular não vai ao cache e outra origem é recusada", async () => {
    const baseId = await newBase("Titular");
    await newText(baseId, "Doc", "Maria Silva");

    const found = await post(`/api/knowledge/bases/${baseId}/find`, { text: "maria" });
    expect(found.headers.get("cache-control")).toContain("no-store");
    expect(await found.json()).toMatchObject({ matches: [{ title: "Doc" }] });
    const crossSite = await call("POST", `/api/knowledge/bases/${baseId}/find`, {
      cookie: boss.cookie,
      body: { text: "maria" },
      origin: "https://outro.exemplo",
    });
    expect(crossSite.status).toBe(403);
  });
});
