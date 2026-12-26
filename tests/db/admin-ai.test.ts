import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { withPlatformScope } from "@/db/rls";
import { auditLog } from "@/db/schema";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { resolveModel } from "@/lib/ai/resolve";
import { seedAiModel } from "@/lib/ai/seed";
import { fakeEmbeddingProvider, fakeProvider } from "@/lib/ai/testing";
import {
  clearAi,
  currentDefaultModel,
  overrideEnv,
  removeTenants,
  tenantWithLimit,
  TEST_MODEL,
} from "./ai-helpers";
import { bodyOf, makePlatformUser } from "./billing-helpers";
import { enableTwoFactor, PASSWORD } from "./security-helpers";
import { call, connectOwner, createTenant, createUser, type TestUser } from "./tenant-helpers";

/** `/api/admin/ai/*`, o catálogo e o que `/api/me` publica da IA. */

const BASE = "/api/admin/ai";
const SECRET = "sk-or-CHAVE-QUE-NAO-PODE-SAIR";
const identity = { password: PASSWORD };

const model = (values: object = {}) => ({
  provider: "alfa",
  modelId: `${TEST_MODEL}${randomUUID()}`,
  label: "Modelo de teste",
  enabled: true,
  isDefault: false,
  capabilities: ["tools"],
  contextTokens: 32_000,
  maxOutputTokens: 4_096,
  inputUsdPerMtok: 0.1,
  outputUsdPerMtok: 0.5,
  cacheReadUsdPerMtok: null,
  cacheWriteUsdPerMtok: null,
  fallbackModelId: null,
  portalAllowed: false,
  ...values,
});

describe("/api/admin/ai", () => {
  let owner: postgres.Sql;
  let support: TestUser;
  let common: TestUser;
  let previousDefault: string | null;
  const restores: Array<() => void> = [];

  /** Cada escrita gasta uma das 5 tentativas por minuto: um proprietário novo por teste. */
  const newOwner = () => makePlatformUser(owner, "platform_owner");

  const send = (
    user: TestUser | undefined,
    method: "GET" | "POST" | "PATCH" | "DELETE",
    path: string,
    body?: unknown,
  ) => call(method, `${BASE}${path}`, { cookie: user?.cookie, body });

  async function create(user: TestUser, values: object = {}) {
    const response = await send(user, "POST", "/models", { ...model(values), identity });
    const body = await bodyOf(response);
    expect(response.status, body.error).toBe(201);
    return body.model as { id: string; modelId: string; isDefault: boolean };
  }

  const auditOf = (id: string) =>
    withPlatformScope("teste", (tx) =>
      tx.select().from(auditLog).where(eq(auditLog.targetId, id)),
    );

  beforeAll(async () => {
    owner = connectOwner();
    previousDefault = await currentDefaultModel();
    support = await makePlatformUser(owner, "platform_support");
    common = await createUser(owner);
    restores.push(overrideEnv({ AI_OPENROUTER_API_KEY: SECRET }));
    setAiProvidersForTests([
      fakeEmbeddingProvider({}, "alfa"),
      { ...fakeProvider([], { id: "xai" }), envKey: "AI_XAI_API_KEY" },
    ]);
  });

  afterEach(() => clearAi(previousDefault));

  afterAll(async () => {
    for (const restore of restores) restore();
    setAiProvidersForTests(undefined);
    await clearAi(previousDefault);
    await removeTenants(owner, []);
    await owner.end();
  });

  const everyRoute = [
    ["GET", "/providers"],
    ["GET", "/models"],
    ["POST", "/models"],
    ["PATCH", "/models/11111111-1111-4111-8111-111111111111"],
    ["DELETE", "/models/11111111-1111-4111-8111-111111111111"],
    ["GET", "/usage"],
  ] as const;

  describe("acesso", () => {
    it.each(everyRoute)("%s %s: 401 sem sessão, 403 sem papel, 404 com o módulo desligado", async (method, path) => {
      const body = method === "GET" ? undefined : {};
      expect((await send(undefined, method, path, body)).status).toBe(401);
      expect((await send(common, method, path, body)).status).toBe(403);

      // A camada de modelo só some com os dois módulos que a usam desligados.
      const restore = overrideEnv({ AI_CHAT_ENABLED: false, KNOWLEDGE_ENABLED: false });
      try {
        expect((await send(support, method, path, body)).status).toBe(404);
        expect((await send(undefined, method, path, body)).status).toBe(404);
      } finally {
        restore();
      }
    });

    it("só com a base de conhecimento ligada, o catálogo responde", async () => {
      const restore = overrideEnv({ AI_CHAT_ENABLED: false });
      try {
        expect((await send(support, "GET", "/usage")).status).toBe(200);
      } finally {
        restore();
      }
    });

    it("o suporte vê só o uso", async () => {
      for (const [method, path] of everyRoute) {
        const response = await send(support, method, path, method === "GET" ? undefined : {});
        expect(response.status, `${method} ${path}`).toBe(path === "/usage" ? 200 : 403);
      }
    });

    it("escrita de outra origem é recusada", async () => {
      const response = await call("POST", `${BASE}/models`, {
        cookie: (await newOwner()).cookie,
        body: { ...model(), identity },
        origin: "https://outro.example",
      });
      expect(response.status).toBe(403);
    });
  });

  it("provedores: diz se há chave, e a chave nunca sai", async () => {
    const response = await send(await newOwner(), "GET", "/providers");
    const text = await response.clone().text();

    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toEqual({
      providers: [
        { id: "alfa", label: "Provedor de teste", envKey: "AI_OPENROUTER_API_KEY", hasKey: true },
        { id: "xai", label: "Provedor de teste", envKey: "AI_XAI_API_KEY", hasKey: false },
      ],
    });
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain(SECRET.slice(-4));
  });

  it("senha errada, ausente ou sem o código do 2FA não grava nada", async () => {
    const user = await newOwner();
    const post = (value: unknown) =>
      send(user, "POST", "/models", { ...model({ modelId: `${TEST_MODEL}senha` }), identity: value });

    expect((await post(undefined)).status).toBe(400);
    expect(await bodyOf(await post({ password: "errada" }))).toMatchObject({
      code: "INVALID_CREDENTIALS",
    });
    await enableTwoFactor(user);
    expect((await post(identity)).status).toBe(403);

    const { models } = (await (await send(await newOwner(), "GET", "/models")).json()) as {
      models: Array<{ modelId: string }>;
    };
    expect(models.filter(({ modelId }) => modelId === `${TEST_MODEL}senha`)).toEqual([]);
  });

  it("a sexta escrita em um minuto espera", async () => {
    const user = await newOwner();
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const response = await send(user, "POST", "/models", {
        ...model(),
        identity: { password: "errada" },
      });
      statuses.push(response.status);
    }
    expect(statuses).toEqual([403, 403, 403, 403, 403, 429]);
  });

  it("cadastra, edita e apaga, com auditoria da plataforma e sem valor livre", async () => {
    const user = await newOwner();
    const created = await create(user, { inputUsdPerMtok: 0.123456 });
    const patched = await send(user, "PATCH", `/models/${created.id}`, {
      label: "Outro nome",
      outputUsdPerMtok: null,
      identity,
    });

    expect((await bodyOf(patched)).model).toMatchObject({
      label: "Outro nome",
      inputUsdPerMtok: 0.123456,
      outputUsdPerMtok: null,
      priced: false,
      available: true,
    });
    expect((await send(user, "DELETE", `/models/${created.id}`, { identity })).status).toBe(200);
    expect((await send(user, "DELETE", `/models/${created.id}`, { identity })).status).toBe(404);

    const rows = await auditOf(created.id);
    expect(rows.map(({ action }) => action).sort()).toEqual([
      "ai.model_created",
      "ai.model_deleted",
      "ai.model_updated",
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ tenantId: null, actorType: "platform", actorId: user.id });
      expect(Object.keys(row.metadata as object).sort()).toEqual([
        "enabled",
        "isDefault",
        "provider",
      ]);
    }
  });

  it("um padrão só, sempre ligado", async () => {
    const user = await newOwner();
    const first = await create(user, { isDefault: true });
    const second = await create(user, { isDefault: true });
    const { models } = (await (await send(user, "GET", "/models")).json()) as {
      models: Array<{ id: string; isDefault: boolean }>;
    };

    expect(models.filter(({ isDefault }) => isDefault).map(({ id }) => id)).toEqual([second.id]);
    expect(first.id).not.toBe(second.id);
    const off = await send(user, "PATCH", `/models/${second.id}`, { enabled: false, identity });
    expect(await bodyOf(off)).toMatchObject({ code: "AI_DEFAULT_DISABLED" });
  });

  it("reserva não pode ser ele mesmo nem fechar um ciclo", async () => {
    const user = await newOwner();
    const a = await create(user);
    const b = await create(user, { fallbackModelId: a.id });
    const patch = async (id: string, fallbackModelId: string) =>
      bodyOf(await send(await newOwner(), "PATCH", `/models/${id}`, { fallbackModelId, identity }));

    expect(await patch(a.id, a.id)).toMatchObject({ code: "AI_FALLBACK_CYCLE" });
    expect(await patch(a.id, b.id)).toMatchObject({ code: "AI_FALLBACK_CYCLE" });
    expect(await patch(a.id, "11111111-1111-4111-8111-111111111111")).toMatchObject({
      code: "AI_FALLBACK_NOT_FOUND",
    });
  });

  it("recusa provedor não registrado, repetido, PDF na xAI, saída maior que a janela e provedor trocado", async () => {
    const existing = await create(await newOwner());
    const post = async (values: object) =>
      bodyOf(await send(await newOwner(), "POST", "/models", { ...model(values), identity }));

    expect(await post({ provider: "removido" })).toMatchObject({
      code: "AI_PROVIDER_NOT_REGISTERED",
    });
    expect(await post({ modelId: existing.modelId })).toMatchObject({ code: "AI_MODEL_EXISTS" });
    expect(await post({ provider: "xai", capabilities: ["pdf"] })).toMatchObject({
      code: "AI_CAPABILITY_UNSUPPORTED",
    });
    expect(await post({ maxOutputTokens: 40_000 })).toMatchObject({ code: "AI_OUTPUT_TOO_LARGE" });
    const change = await send(await newOwner(), "PATCH", `/models/${existing.id}`, {
      provider: "xai",
      identity,
    });
    expect(change.status).toBe(400);
  });

  /** Um modelo de vetores como a tela o manda: sem saída, sem reserva, fora do portal. */
  const vectorModel = (values: object = {}) =>
    model({
      kind: "embedding",
      dimensions: 1536,
      capabilities: [],
      maxOutputTokens: 0,
      inputUsdPerMtok: 0.02,
      outputUsdPerMtok: null,
      ...values,
    });

  it("cadastra modelo de vetores: saída zero, preço de saída zero e fora da conversa", async () => {
    const user = await newOwner();
    const chat = await create(user, { isDefault: true });
    const response = await send(user, "POST", "/models", {
      ...vectorModel({ capabilities: ["tools"], cacheReadUsdPerMtok: 1 }),
      identity,
    });
    const body = await bodyOf(response);

    expect(response.status, body.error).toBe(201);
    expect(body.model).toMatchObject({
      kind: "embedding",
      dimensions: 1536,
      maxOutputTokens: 0,
      outputUsdPerMtok: 0,
      cacheReadUsdPerMtok: null,
      capabilities: [],
      priced: true,
      available: true,
    });
    // Escolhido ou não, ele nunca conversa: vale o padrão.
    const stored = body.model as { id: string; modelId: string };
    const resolved = await resolveModel({
      tenantId: null,
      surface: "admin",
      threadModel: `alfa:${stored.modelId}`,
    });
    expect(resolved.model.id).toBe(chat.id);
  });

  it("modelo de vetores não é padrão, nem do portal, nem reserva, e pede a dimensão", async () => {
    const [first, second] = [await newOwner(), await newOwner()];
    const refused = async (user: TestUser, values: object, code: string) => {
      const response = await send(user, "POST", "/models", { ...values, identity });
      expect([response.status, (await bodyOf(response)).code]).toEqual([400, code]);
    };

    await refused(first, vectorModel({ isDefault: true }), "AI_EMBEDDING_NOT_CHAT");
    await refused(first, vectorModel({ portalAllowed: true }), "AI_EMBEDDING_NOT_CHAT");
    await refused(first, vectorModel({ dimensions: null }), "AI_DIMENSIONS_REQUIRED");
    await refused(first, vectorModel({ provider: "xai" }), "AI_CAPABILITY_UNSUPPORTED");
    await refused(first, model({ maxOutputTokens: 0 }), "AI_OUTPUT_REQUIRED");

    const vectors = await create(second, vectorModel());
    await refused(second, model({ fallbackModelId: vectors.id }), "AI_FALLBACK_NOT_FOUND");
    await refused(second, vectorModel({ fallbackModelId: vectors.id }), "AI_EMBEDDING_NOT_CHAT");

    // O tipo não muda na edição: os vetores já gravados são de um modelo de vetores.
    const patch = await send(second, "PATCH", `/models/${vectors.id}`, { kind: "chat", identity });
    expect(patch.status).toBe(400);
  });

  it("o que está no catálogo é o que roda", async () => {
    const user = await newOwner();
    const created = await create(user, { isDefault: true });
    const input = { tenantId: null, surface: "admin" } as const;

    expect((await resolveModel(input)).model.id).toBe(created.id);
    await send(user, "PATCH", `/models/${created.id}`, { inputUsdPerMtok: null, identity });
    await expect(resolveModel(input)).rejects.toMatchObject({ code: "AI_NO_MODEL" });
  });

  it("uso: período fechado e sem dado de pessoa", async () => {
    const response = await send(support, "GET", "/usage?days=30");
    expect(await response.json()).toMatchObject({
      days: 30,
      today: { spentUsd: expect.any(Number), budgetUsd: 5, tenantShareUsd: 1.25 },
      byTenantDay: expect.any(Array),
      truncated: expect.any(Boolean),
      byModel: expect.any(Array),
    });
    expect((await send(support, "GET", "/usage?days=31")).status).toBe(400);
  });

  it("o seed só cadastra com o catálogo vazio", async () => {
    await create(await newOwner());
    const restore = overrideEnv({ AI_SEED_MODEL: `alfa:${TEST_MODEL}seed` });
    try {
      expect(await seedAiModel()).toBe(false);
    } finally {
      restore();
    }
  });

  it("/api/me: limite resolvido (ausente é 0), uso do mês e o menu só com o módulo ligado", async () => {
    const user = await createUser(owner);
    const { id } = await createTenant(user, "Clínica IA");
    const me = async (who = user) =>
      (await call("GET", "/api/me", { cookie: who.cookie })).json() as Promise<{
        limits: Record<string, number>;
        features: string[];
        usage: unknown;
        ai?: unknown;
      }>;

    await tenantWithLimit(owner, id, undefined);
    expect(await me()).toMatchObject({
      limits: { ai_messages_month: 0 },
      usage: { ai_messages_month: 0 },
      ai: { admin: false },
    });
    await tenantWithLimit(owner, id, 100);
    expect((await me()).limits.ai_messages_month).toBe(100);
    await tenantWithLimit(owner, id, 100, { status: "expired" });
    expect((await me()).limits.ai_messages_month).toBe(0);
    // O suporte não tem o assistente do `/admin`, ligado ou não.
    expect((await me(support)).ai).toEqual({
      admin: true,
      adminChat: { enabled: false, manage: false },
    });

    const restore = overrideEnv({ AI_CHAT_ENABLED: false });
    try {
      expect(await me(support)).not.toHaveProperty("ai");
    } finally {
      restore();
    }
  });
});
