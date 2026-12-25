import { randomBytes, randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { withTenant } from "@/db/rls";
import { aiProviderKey } from "@/db/schema";
import { markKeyInvalid, tenantKey } from "@/lib/ai/keys";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { embedModel } from "@/lib/ai/run";
import {
  fakeEmbeddingProvider,
  type FakeProvider,
  fakeProvider,
  type FakeTurn,
  providerError,
} from "@/lib/ai/testing";
import { monthlyMessagesUsed, readPlatformSpend } from "@/lib/ai/usage-store";
import { resetEnvForTests } from "@/lib/env";
import type { AiChatConfig, AiKeys, AiSettings } from "@/lib/schemas/ai-chat";
import { rotateCredentials } from "@/lib/tenant/credentials";
import {
  chatEnv,
  type ChatTenant,
  chatTenant,
  chunksOf,
  codeOf,
  defaultTestModel,
  endChat,
  insertModel,
  PASSWORD,
  send,
  settledThread,
  settingsOf,
  textIn,
} from "./ai-chat-helpers";
import { currentDefaultModel, overrideEnv, removeTenants, TEST_MODEL } from "./ai-helpers";
import { asPlatform } from "./billing-helpers";
import { call, connectOwner } from "./tenant-helpers";

/**
 * Chave própria da organização (AC7). As regras que valem dinheiro: a cifra de uma organização não abre
 * em outra, chave recusada nunca cai para a da plataforma, nem no reserva, e quem paga a própria chave
 * não gasta a cota nem o teto da plataforma.
 */

const PLATFORM = "chave-de-teste";
const OWN = "sk-propria-da-organizacao-ABCD";
const OTHER = "sk-outra-da-organizacao-EFGH";

let owner: postgres.Sql;
let a: ChatTenant;
let b: ChatTenant;
let main: Awaited<ReturnType<typeof defaultTestModel>>;
let previousDefault: string | null;
let restoreEnv = () => {};
const extra: string[] = [];

beforeAll(async () => {
  owner = connectOwner();
  previousDefault = await currentDefaultModel();
  restoreEnv = chatEnv({ AI_OPENROUTER_API_KEY: PLATFORM });
  main = await defaultTestModel();
  use([]);
  a = await chatTenant(owner);
  b = await chatTenant(owner);
}, 60_000);

/**
 * O limite é de 5 por minuto, e os testes gastam mais: cada cadastro começa com contadores novos. O
 * limite em si continua valendo dentro da rodada, e tem o teste dele.
 */
const round = vi.hoisted(() => ({ number: 0 }));
vi.mock("@/api/rate-limit", async (original) => {
  const real = await original<typeof import("@/api/rate-limit")>();
  return {
    ...real,
    rateLimit: (options: Parameters<typeof real.rateLimit>[0]) =>
      real.rateLimit({
        ...options,
        key: async (c) => `${round.number}:${await (options.key ?? real.clientKey)(c)}`,
      }),
  };
});
const nextMinute = () => {
  round.number += 1;
};

beforeEach(nextMinute);

afterEach(async () => {
  vi.unstubAllEnvs();
  resetEnvForTests();
  restoreEnv = chatEnv({ AI_OPENROUTER_API_KEY: PLATFORM });
  await asPlatform(
    owner,
    (tx) => tx`delete from ai_provider_key where tenant_id in ${tx([a.tenantId, b.tenantId])}`,
  );
});

afterAll(async () => {
  restoreEnv();
  await endChat(previousDefault);
  await removeTenants(owner, [a.tenantId, b.tenantId, ...extra]);
  await owner.end();
});

type Options = Parameters<typeof fakeProvider>[1];

function use(turns: FakeTurn[], options: Options = {}, ...others: FakeProvider[]) {
  const provider = fakeProvider(turns, options);
  setAiProvidersForTests([provider, ...others]);
  return provider;
}

const put = (cookie: string, apiKey: string, provider = "fake", password = PASSWORD) =>
  call("PUT", `/api/ai/keys/${provider}`, { cookie, body: { apiKey, identity: { password } } });
const remove = (cookie: string, provider = "fake", password = PASSWORD) =>
  call("DELETE", `/api/ai/keys/${provider}`, { cookie, body: { identity: { password } } });
const keysOf = async (cookie: string) =>
  (await (await call("GET", "/api/ai/keys", { cookie })).json()) as AiKeys;
const configOf = async (cookie: string) =>
  (await (await call("GET", "/api/ai/config", { cookie })).json()) as AiChatConfig;

/** Cadastra pela API, com um provedor que aceita a chave. */
async function saveKey(tenant: ChatTenant, apiKey = OWN) {
  nextMinute();
  use([]);
  const response = await put(tenant.owner.cookie, apiKey);
  expect(response.status, await response.clone().text()).toBe(200);
}

type Raw = {
  id: string;
  encrypted_secret: string;
  key_version: number;
  status: string;
  last4: string;
  updated_at: Date;
};
const rawKey = async (tenantId: string) => {
  const [row] = await asPlatform(
    owner,
    (tx) => tx<Raw[]>`select * from ai_provider_key where tenant_id = ${tenantId}`,
  );
  return row;
};
const auditOf = (tenantId: string) =>
  asPlatform(
    owner,
    (tx) => tx<{ action: string; metadata: unknown; actor_type: string }[]>`
      select action, metadata, actor_type from audit_log
      where tenant_id = ${tenantId} and action like 'ai.key%' order by created_at, id`,
  );
const usageOf = (threadId: string) =>
  asPlatform(
    owner,
    (tx) => tx<{ key_origin: string; error_code: string | null }[]>`
      select key_origin, error_code from ai_usage where thread_id = ${threadId}`,
  );

describe("isolamento e guarda", () => {
  it("a tabela tem RLS forçado, e uma organização não lê nem grava a chave da outra", async () => {
    await saveKey(a);
    const [table] = await owner<{ relrowsecurity: boolean; relforcerowsecurity: boolean }[]>`
      select relrowsecurity, relforcerowsecurity from pg_class where oid = 'ai_provider_key'::regclass`;
    expect(table).toEqual({ relrowsecurity: true, relforcerowsecurity: true });

    expect(await withTenant(b.tenantId, (tx) => tx.select().from(aiProviderKey))).toEqual([]);
    expect(await tenantKey(b.tenantId, "fake")).toEqual({ status: "absent" });
    await expect(
      withTenant(b.tenantId, (tx) =>
        tx.insert(aiProviderKey).values({
          tenantId: a.tenantId,
          provider: "outro",
          encryptedSecret: "x",
          keyVersion: 1,
          last4: "x",
        }),
      ),
    ).rejects.toThrow();
  });

  it("o texto cifrado de uma organização não decifra em outra, e o turno não usa a plataforma", async () => {
    await saveKey(a);
    const stolen = await rawKey(a.tenantId);
    await saveKey(b, OTHER);
    await asPlatform(
      owner,
      (tx) => tx`update ai_provider_key set encrypted_secret = ${stolen?.encrypted_secret ?? ""}
                 where tenant_id = ${b.tenantId}`,
    );

    expect(await tenantKey(b.tenantId, "fake")).toEqual({ status: "invalid" });
    const provider = use([{ text: "não pode" }]);
    const response = await send(b.member.cookie, randomUUID());
    expect([response.status, await codeOf(response)]).toEqual([502, "AI_KEY_INVALID"]);
    expect(provider.calls).toHaveLength(0);
    // A tela do owner não chama de boa uma chave que não abre.
    expect((await keysOf(b.owner.cookie)).providers[0]?.key?.status).toBe("invalid");
  });

  it("a chave só volta como os quatro últimos caracteres; nem banco, nem auditoria a têm", async () => {
    use([]);
    const saved = await put(a.owner.cookie, OWN);
    const listed = await call("GET", "/api/ai/keys", { cookie: a.owner.cookie });
    const texts = [await saved.text(), await listed.text()];
    texts.push(JSON.stringify(await rawKey(a.tenantId)), JSON.stringify(await auditOf(a.tenantId)));

    for (const text of texts) expect(text).not.toContain("propria-da-organizacao");
    expect(JSON.parse(texts[0] ?? "")).toMatchObject({
      providers: [{ id: "fake", label: "Provedor de teste", key: { last4: "ABCD", status: "active" } }],
    });
    expect((await auditOf(a.tenantId)).at(-1)).toMatchObject({
      action: "ai.key_saved",
      metadata: { provider: "fake" },
    });
  });

  it("rotação da chave de cifra recifra e mantém a situação e a data", async () => {
    await saveKey(a);
    const before = await rawKey(a.tenantId);
    vi.stubEnv("CREDENTIALS_ENCRYPTION_KEY_PREVIOUS", process.env.CREDENTIALS_ENCRYPTION_KEY ?? "");
    vi.stubEnv("CREDENTIALS_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("CREDENTIALS_KEY_VERSION", "2");
    resetEnvForTests();

    expect((await rotateCredentials()).rotated).toBeGreaterThan(0);
    expect((await rotateCredentials()).rotated).toBe(0);
    const after = await rawKey(a.tenantId);
    expect(after).toMatchObject({ key_version: 2, status: "active", updated_at: before?.updated_at });
    expect(after?.encrypted_secret).toMatch(/^v2:/);

    vi.stubEnv("CREDENTIALS_ENCRYPTION_KEY_PREVIOUS", "");
    resetEnvForTests();
    const state = await tenantKey(a.tenantId, "fake");
    expect(state.status === "active" && state.key.reveal()).toBe(OWN);
  });
});

describe("cadastrar e remover", () => {
  it("chave recusada ou não provada não é gravada, e não apaga a que existe", async () => {
    await saveKey(a);
    for (const [keyCheck, status, code] of [
      ["invalid", 422, "AI_KEY_REFUSED"],
      ["unavailable", 502, "AI_KEY_UNCHECKED"],
    ] as const) {
      use([], { keyCheck });
      const response = await put(a.owner.cookie, OTHER);
      const text = await response.text();
      expect([response.status, JSON.parse(text).code]).toEqual([status, code]);
      expect(text).not.toContain("outra-da");
    }
    expect((await rawKey(a.tenantId))?.last4).toBe("ABCD");
  });

  it("pede senha antes de falar com o provedor; provedor fora do registro é 404", async () => {
    const provider = use([]);
    const wrong = await put(a.owner.cookie, OWN, "fake", "Senha-errada-999");
    expect([wrong.status, await codeOf(wrong)]).toEqual([403, "INVALID_CREDENTIALS"]);
    expect(provider.keyChecks).toBe(0);
    expect((await put(a.owner.cookie, OWN, "inexistente")).status).toBe(404);
    expect((await remove(a.owner.cookie, "inexistente")).status).toBe(404);

    await saveKey(a);
    expect((await remove(a.owner.cookie, "fake", "Senha-errada-999")).status).toBe(403);
    expect(await rawKey(a.tenantId)).toBeDefined();
  });

  it("corpo estrito: chave curta, com espaço no meio ou campo a mais é 400, sem eco", async () => {
    use([]);
    const bodies = [
      { apiKey: "curta" },
      { apiKey: "sk-com espaço-no-meio-da-chave" },
      { apiKey: OWN, baseURL: "https://exemplo.test" },
    ];
    for (const body of bodies) {
      const response = await call("PUT", "/api/ai/keys/fake", {
        cookie: a.owner.cookie,
        body: { ...body, identity: { password: PASSWORD } },
      });
      expect(response.status).toBe(400);
      expect(await response.text()).not.toContain(body.apiKey);
    }
  });

  it("organização excluída durante o teste da chave: nada é gravado", async () => {
    const provider = fakeProvider([]);
    provider.validateKey = async () => {
      await asPlatform(
        owner,
        (tx) => tx`update organization set status = 'deleted' where id = ${b.tenantId}`,
      );
      return "ok";
    };
    setAiProvidersForTests([provider]);
    try {
      expect((await put(b.owner.cookie, OWN)).status).toBe(404);
      expect(await rawKey(b.tenantId)).toBeUndefined();
    } finally {
      await asPlatform(
        owner,
        (tx) => tx`update organization set status = 'active' where id = ${b.tenantId}`,
      );
    }
  });

  it("cinco tentativas por minuto por organização", async () => {
    use([], { keyCheck: "unavailable" });
    const statuses: number[] = [];
    for (let index = 0; index < 6; index += 1) {
      statuses.push((await put(a.owner.cookie, OWN)).status);
    }
    expect(statuses).toEqual([502, 502, 502, 502, 502, 429]);
  });

  it("remover devolve a organização à chave da plataforma; remover de novo é 404", async () => {
    await saveKey(a);
    expect((await remove(a.owner.cookie)).status).toBe(200);
    expect(await rawKey(a.tenantId)).toBeUndefined();
    expect((await auditOf(a.tenantId)).at(-1)).toMatchObject({ action: "ai.key_removed" });
    expect((await remove(a.owner.cookie)).status).toBe(404);

    const provider = use([{ text: "ok" }]);
    await chunksOf(await send(a.member.cookie, randomUUID()));
    expect(provider.calls[0]?.apiKey).toBe(PLATFORM);
  });
});

describe("quem paga", () => {
  it("chave própria roda sem gastar a cota do mês nem o teto do dia, mesmo com os dois no fim", async () => {
    const full = await chatTenant(owner, 0);
    extra.push(full.tenantId);
    const restore = overrideEnv({ AI_DAILY_BUDGET_USD: 0 });
    try {
      const refused = await send(full.member.cookie, randomUUID());
      expect(refused.status).toBe(429);

      await saveKey(full);
      const spent = (await readPlatformSpend()).byTenant.get(full.tenantId) ?? 0n;
      const provider = use([{ text: "resposta" }]);
      const id = randomUUID();
      expect(textIn(await chunksOf(await send(full.member.cookie, id)))).toBe("resposta");
      expect(provider.calls[0]?.apiKey).toBe(OWN);
      expect((await settledThread(full.member.cookie, id)).messages.at(-1)?.status).toBe("complete");
      expect(await usageOf(id)).toEqual([{ key_origin: "tenant", error_code: null }]);
      expect(await monthlyMessagesUsed(full.tenantId)).toBe(0);
      expect((await readPlatformSpend()).byTenant.get(full.tenantId) ?? 0n).toBe(spent);

      // A tela precisa saber que a cota cheia não vale aqui.
      const config = await configOf(full.member.cookie);
      expect(config.usage).toEqual({ used: 0, limit: 0 });
      expect(config.defaultModel).toMatchObject({ ownKey: true });
    } finally {
      restore();
    }
  });

  it("chave recusada pelo provedor: marca, avisa e nunca usa a da plataforma", async () => {
    await saveKey(a);
    const used = await monthlyMessagesUsed(a.tenantId);
    const provider = use([{ throws: providerError(401) }, { text: "não pode" }], { keyCheck: "invalid" });
    const first = randomUUID();
    const refused = await send(a.member.cookie, first);
    expect([refused.status, await codeOf(refused)]).toEqual([502, "AI_KEY_INVALID"]);
    expect((await rawKey(a.tenantId))?.status).toBe("invalid");
    expect((await auditOf(a.tenantId)).at(-1)).toMatchObject({
      action: "ai.key_invalidated",
      actor_type: "system",
      metadata: { provider: "fake" },
    });

    // O turno seguinte nem chega ao provedor.
    const again = await send(a.member.cookie, randomUUID());
    expect(await codeOf(again)).toBe("AI_KEY_INVALID");
    expect(provider.calls.map(({ apiKey }) => apiKey)).toEqual([OWN]);
    expect(await monthlyMessagesUsed(a.tenantId)).toBe(used);

    // Recusada, e não "ainda não configurada", para a pessoa e para o owner.
    expect(await configOf(a.member.cookie)).toMatchObject({ defaultModel: null, keyRefused: true, models: [] });
    expect(await settingsOf(a.owner.cookie)).toMatchObject({ configured: false, keyRefused: true });

    // Trocar a chave resolve.
    await saveKey(a, OTHER);
    const fixed = use([{ text: "voltou" }]);
    expect(textIn(await chunksOf(await send(a.member.cookie, randomUUID())))).toBe("voltou");
    expect(fixed.calls[0]?.apiKey).toBe(OTHER);
  });

  it("403 não invalida a chave, nem o 401 que o teste não confirma", async () => {
    await saveKey(a);
    for (const [status, keyCheck] of [
      [403, "invalid"],
      [401, "ok"],
      [401, "unavailable"],
    ] as const) {
      use([{ throws: providerError(status) }], { keyCheck });
      const response = await send(a.member.cookie, randomUUID());
      expect(await codeOf(response)).toBe("AI_ERROR");
      expect((await rawKey(a.tenantId))?.status).toBe("active");
    }
  });

  it("turno antigo não invalida a chave que o owner acabou de trocar", async () => {
    await saveKey(a);
    const old = await tenantKey(a.tenantId, "fake");
    if (old.status !== "active") throw new Error("chave não lida");
    await saveKey(a, OTHER);

    await markKeyInvalid(old.key);
    expect(await rawKey(a.tenantId)).toMatchObject({ status: "active", last4: "EFGH" });
  });

  it("o reserva de outro provedor sem chave da organização não roda com a da plataforma", async () => {
    const fallback = await insertModel({ provider: "reserva", modelId: `${TEST_MODEL}${randomUUID()}` });
    await asPlatform(
      owner,
      (tx) => tx`update ai_model set fallback_model_id = ${fallback.id} where id = ${main.id}`,
    );
    const { resetCatalogCache } = await import("@/lib/ai/catalog");
    try {
      await saveKey(a);
      resetCatalogCache();
      const down = [{ throws: providerError(503) }, { throws: providerError(503) }];
      const reserve = fakeProvider([{ text: "reserva" }], { id: "reserva" });
      use(down, {}, reserve);
      const response = await send(a.member.cookie, randomUUID());
      expect(await codeOf(response)).toBe("AI_PROVIDER_UNAVAILABLE");
      expect(reserve.calls).toHaveLength(0);

      // Sem chave própria, o mesmo reserva roda com a da plataforma: a recusa acima é pela origem.
      use(down, {}, reserve);
      expect(textIn(await chunksOf(await send(b.member.cookie, randomUUID())))).toBe("reserva");
    } finally {
      await asPlatform(
        owner,
        (tx) => tx`update ai_model set fallback_model_id = null where id = ${main.id}`,
      );
      resetCatalogCache();
    }
  });

  it("vetores seguem a mesma ordem de chave, e a recusa também marca a chave", async () => {
    const model = await insertModel({
      kind: "embedding",
      dimensions: 4,
      maxOutputTokens: 0,
      outputUsdPerMtok: "0",
    });
    const run = () =>
      embedModel({
        purpose: "embedding",
        modelRef: `fake:${model.modelId}`,
        values: ["texto"],
        kind: "document",
        tenantId: a.tenantId,
        userId: null,
      });
    await saveKey(a);

    const good = fakeEmbeddingProvider();
    setAiProvidersForTests([good]);
    await run();
    expect(good.embeddingCalls.map(({ apiKey }) => apiKey)).toEqual([OWN]);

    const bad = fakeEmbeddingProvider({ throws: () => providerError(401) });
    bad.validateKey = async () => "invalid";
    setAiProvidersForTests([bad]);
    await expect(run()).rejects.toMatchObject({ code: "AI_KEY_INVALID" });
    await expect(run()).rejects.toMatchObject({ code: "AI_KEY_INVALID" });
    expect(bad.embeddingCalls).toHaveLength(1);
    expect((await rawKey(a.tenantId))?.status).toBe("invalid");
  });
});

describe("modelos oferecidos", () => {
  const offered = async (cookie: string) =>
    ((await (await call("GET", "/api/ai/settings", { cookie })).json()) as AiSettings).models;

  it("modelo sem preço, ou sem chave da plataforma, aparece só para quem tem a chave própria", async () => {
    use([]);
    const unpriced = await insertModel({ inputUsdPerMtok: null, outputUsdPerMtok: null });
    const ids = async (tenant: ChatTenant) =>
      (await offered(tenant.owner.cookie)).map(({ id }) => id);
    expect(await ids(a)).not.toContain(unpriced.id);

    await saveKey(a);
    expect(await ids(a)).toContain(unpriced.id);
    expect(await ids(b)).not.toContain(unpriced.id);

    const restore = overrideEnv({ AI_OPENROUTER_API_KEY: "" });
    try {
      expect(await ids(a)).toContain(main.id);
      expect(await ids(b)).toEqual([]);
      expect(await configOf(b.member.cookie)).toMatchObject({ defaultModel: null, keyRefused: false });
    } finally {
      restore();
    }
  });

  it("modelo de vetores não é oferecido para conversar", async () => {
    use([]);
    const vectors = await insertModel({
      kind: "embedding",
      dimensions: 4,
      maxOutputTokens: 0,
      outputUsdPerMtok: "0",
    });
    expect((await offered(a.owner.cookie)).map(({ id }) => id)).not.toContain(vectors.id);
  });
});
