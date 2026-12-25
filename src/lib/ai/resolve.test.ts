import { inspect } from "node:util";
import { describe, expect, it, vi } from "vitest";
import type { AiModelRow } from "@/db/schema/ai";
import type { AiKeyOrigin } from "@/lib/ai/constants";
import { platformKey, type TenantKeyState } from "@/lib/ai/keys";
import { type ResolveDeps, resolveFallback, resolveModel } from "@/lib/ai/resolve";
import { fakeKey, fakeModel, fakeProvider } from "@/lib/ai/testing";

const env = vi.hoisted(() => ({}) as { AI_OPENROUTER_API_KEY?: string });
vi.mock("@/lib/env", async (original) => ({ ...(await original<object>()), getEnv: () => env }));

const TENANT = "11111111-1111-4111-8111-111111111111";
const alpha = fakeProvider([], { id: "alpha" });
const beta = fakeProvider([], { id: "beta" });
const model = (modelId: string, values: Partial<AiModelRow> = {}) =>
  fakeModel({ provider: "alpha", modelId, ...values });

const own = (provider: string): TenantKeyState => ({
  status: "active",
  key: fakeKey("tenant", provider, "chave-da-organizacao"),
});

function deps(catalog: AiModelRow[], values: Partial<ResolveDeps> = {}): ResolveDeps {
  return {
    catalog: async () => catalog,
    provider: (id) => [alpha, beta].find((provider) => provider.id === id) ?? null,
    preferences: async () => ({
      defaultModelId: null,
      portalModelId: null,
      allowModelChoice: true,
    }),
    tenantKey: async () => ({ status: "absent" }),
    platformKey: (provider) => fakeKey("platform", provider.id),
    ...values,
  };
}

const app = { tenantId: TENANT, surface: "app" } as const;

describe("qual modelo roda", () => {
  const platform = model("padrao", { isDefault: true, portalAllowed: true });
  const tenant = model("da-organizacao", { portalAllowed: true });
  const chosen = model("da-conversa");
  const catalog = [chosen, tenant, platform];
  const prefers = (values: object) => ({
    preferences: async () => ({
      defaultModelId: tenant.id,
      portalModelId: null,
      allowModelChoice: true,
      ...values,
    }),
  });

  it("conversa, depois organização, depois plataforma", async () => {
    const run = (threadModel: "alpha:da-conversa" | null, values = {}) =>
      resolveModel({ ...app, threadModel }, deps(catalog, prefers(values)));

    expect((await run("alpha:da-conversa")).model.id).toBe(chosen.id);
    expect((await run(null)).model.id).toBe(tenant.id);
    expect((await run(null, { defaultModelId: null })).model.id).toBe(platform.id);
    // A organização não deixa trocar: a escolha gravada na conversa não vale.
    expect((await run("alpha:da-conversa", { allowModelChoice: false })).model.id).toBe(tenant.id);
  });

  it("modelo desligado, apagado ou de provedor não registrado passa para o próximo", async () => {
    for (const broken of [
      { ...chosen, enabled: false },
      { ...chosen, provider: "removido" },
      model("outro"),
    ]) {
      const resolved = await resolveModel(
        { ...app, threadModel: `${broken.provider}:da-conversa` },
        deps([broken, platform]),
      );
      expect(resolved.model.id).toBe(platform.id);
    }
  });

  it("no portal vale o modelo do portal, e só o que a plataforma liberou", async () => {
    const portal = { tenantId: TENANT, surface: "portal" } as const;
    const run = (values: object, rows = catalog) =>
      resolveModel({ ...portal, threadModel: null }, deps(rows, prefers(values)));

    expect((await run({ portalModelId: tenant.id })).model.id).toBe(tenant.id);
    // `defaultModelId` é da equipe: o portal não o usa.
    expect((await run({})).model.id).toBe(platform.id);
    expect((await run({ portalModelId: chosen.id })).model.id).toBe(platform.id);
    await expect(run({}, [{ ...platform, portalAllowed: false }])).rejects.toMatchObject({
      code: "AI_NO_MODEL",
    });
  });

  it("sem nada válido recusa", async () => {
    await expect(resolveModel(app, deps([]))).rejects.toMatchObject({
      code: "AI_NO_MODEL",
      status: 503,
    });
  });
});

describe("quem paga", () => {
  const priced = model("com-preco", { isDefault: true });
  const unpriced = model("sem-preco", { isDefault: true, outputUsdPerMtok: null });

  it("a chave da organização vem antes da chave da plataforma", async () => {
    const { key } = await resolveModel(
      app,
      deps([priced], { tenantKey: async (_tenant, provider) => own(provider) }),
    );

    expect(key.origin).toBe("tenant");
    expect(key.reveal()).toBe("chave-da-organizacao");
  });

  it("chave da organização recusada nunca cai para a da plataforma", async () => {
    await expect(
      resolveModel(app, deps([priced], { tenantKey: async () => ({ status: "invalid" }) })),
    ).rejects.toMatchObject({ code: "AI_KEY_INVALID" });
  });

  it("sem chave nenhuma recusa", async () => {
    await expect(
      resolveModel(app, deps([priced], { platformKey: () => null })),
    ).rejects.toMatchObject({ code: "AI_NO_KEY" });
  });

  it("modelo sem preço só roda com a chave da organização", async () => {
    await expect(resolveModel(app, deps([unpriced]))).rejects.toMatchObject({
      code: "AI_NO_MODEL",
    });

    const paid = await resolveModel(
      app,
      deps([unpriced], { tenantKey: async (_tenant, provider) => own(provider) }),
    );
    expect(paid.model.id).toBe(unpriced.id);
  });

  it("o /admin usa sempre a chave da plataforma", async () => {
    let asked = false;
    const { key } = await resolveModel(
      { tenantId: TENANT, surface: "admin" },
      deps([priced], {
        tenantKey: async (_tenant, provider) => {
          asked = true;
          return own(provider);
        },
      }),
    );

    expect(key.origin).toBe("platform");
    expect(asked).toBe(false);
  });
});

describe("reserva", () => {
  const fallback = model("reserva", { provider: "beta", portalAllowed: true });
  const main = model("principal", { fallbackModelId: fallback.id, portalAllowed: true });
  const from = (origin: AiKeyOrigin, surface: "app" | "portal" = "app") => ({
    model: main,
    provider: alpha,
    key: fakeKey(origin, "alpha"),
    surface,
    tenantId: TENANT,
  });

  it("mantém a origem da chave", async () => {
    const platform = await resolveFallback(from("platform"), deps([main, fallback]));
    expect(platform).toMatchObject({ model: { id: fallback.id }, provider: { id: "beta" } });
    expect(platform?.key.origin).toBe("platform");

    const tenant = await resolveFallback(
      from("tenant"),
      deps([main, fallback], { tenantKey: async (_tenant, provider) => own(provider) }),
    );
    expect(tenant?.key.origin).toBe("tenant");
  });

  it("organização sem chave do provedor do reserva fica sem reserva, nunca com a da plataforma", async () => {
    expect(await resolveFallback(from("tenant"), deps([main, fallback]))).toBeNull();
    expect(
      await resolveFallback(
        from("tenant"),
        deps([main, fallback], { tenantKey: async () => ({ status: "invalid" }) }),
      ),
    ).toBeNull();
  });

  it("a chave da plataforma não passa para a da organização", async () => {
    const next = await resolveFallback(
      from("platform"),
      deps([main, fallback], { tenantKey: async (_tenant, provider) => own(provider) }),
    );
    expect(next?.key.origin).toBe("platform");
  });

  it("o reserva passa pelas mesmas condições", async () => {
    const run = (values: Partial<AiModelRow>, surface: "app" | "portal" = "app") =>
      resolveFallback(from("platform", surface), deps([main, { ...fallback, ...values }]));

    expect(await run({ enabled: false })).toBeNull();
    expect(await run({ provider: "removido" })).toBeNull();
    expect(await run({ inputUsdPerMtok: null })).toBeNull();
    expect(await run({ portalAllowed: false }, "portal")).toBeNull();
    expect(await run({ portalAllowed: false }, "app")).not.toBeNull();
  });
});

describe("platformKey", () => {
  const provider = { id: "alpha", envKey: "AI_OPENROUTER_API_KEY" } as const;

  it("a chave não aparece em JSON nem em inspeção", () => {
    env.AI_OPENROUTER_API_KEY = "sk-or-SEGREDO";
    const key = platformKey(provider);

    expect(key?.reveal()).toBe("sk-or-SEGREDO");
    expect(JSON.stringify({ key }) + inspect(key, { showHidden: true, depth: 5 })).not.toContain(
      "SEGREDO",
    );
  });

  it("variável vazia é chave ausente", () => {
    env.AI_OPENROUTER_API_KEY = undefined;
    expect(platformKey(provider)).toBeNull();
  });
});
