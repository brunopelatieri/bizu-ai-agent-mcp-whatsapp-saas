import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AiProviderKeyRow } from "@/db/schema/ai";
import { keyStateOf, markKeyInvalid, saveTenantKey, sealTenantKey } from "@/lib/ai/keys";
import { fakeKey, fakeProvider } from "@/lib/ai/testing";
import { decryptSecret, SecretDecryptError } from "@/lib/crypto/secrets";

const env = vi.hoisted(() => ({
  CREDENTIALS_ENCRYPTION_KEY: "",
  CREDENTIALS_ENCRYPTION_KEY_PREVIOUS: "",
  CREDENTIALS_KEY_VERSION: 1,
}));
const logError = vi.hoisted(() => vi.fn());
const withTenant = vi.hoisted(() => vi.fn());
vi.mock("@/lib/env", async (original) => ({ ...(await original<object>()), getEnv: () => env }));
vi.mock("@/api/log", () => ({ logError }));
vi.mock("@/db/rls", async (original) => ({ ...(await original<object>()), withTenant }));

const TENANT_A = "11111111-1111-4111-8111-111111111111";
const TENANT_B = "22222222-2222-4222-8222-222222222222";
const SECRET = "sk-chave-da-organizacao-WXYZ";

const rowOf = (values: Partial<AiProviderKeyRow> = {}): AiProviderKeyRow => ({
  id: "33333333-3333-4333-8333-333333333333",
  tenantId: TENANT_A,
  provider: "fake",
  ...sealTenantKey(TENANT_A, "fake", SECRET),
  status: "active",
  validatedAt: new Date(),
  invalidAt: null,
  createdBy: null,
  createdAt: new Date(),
  updatedAt: new Date(),
  ...values,
});

beforeEach(() => {
  env.CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  vi.clearAllMocks();
});

describe("cifra da chave própria", () => {
  it("prende o texto à organização e ao provedor, e guarda só os quatro últimos em claro", () => {
    const sealed = sealTenantKey(TENANT_A, "openai", SECRET);

    expect(sealed.last4).toBe("WXYZ");
    expect(sealed.encryptedSecret).not.toContain("organizacao");
    expect(decryptSecret(sealed.encryptedSecret, `ai:${TENANT_A}:openai`)).toBe(SECRET);
    for (const aad of [`ai:${TENANT_B}:openai`, `ai:${TENANT_A}:google`, `${TENANT_A}:openai`]) {
      expect(() => decryptSecret(sealed.encryptedSecret, aad)).toThrow(SecretDecryptError);
    }
  });
});

describe("keyStateOf", () => {
  it("chave ativa sai opaca: JSON, inspect e console não a mostram", () => {
    const state = keyStateOf(rowOf());

    expect(state.status).toBe("active");
    if (state.status !== "active") return;
    expect(state.key.reveal()).toBe(SECRET);
    expect(state.key.origin).toBe("tenant");
    expect(JSON.stringify(state)).not.toContain(SECRET);
    expect(inspect(state, { depth: 10, showHidden: true })).not.toContain(SECRET);
  });

  it("sem linha é ausente; recusada é inválida", () => {
    expect(keyStateOf(undefined)).toEqual({ status: "absent" });
    expect(keyStateOf(rowOf({ status: "invalid" }))).toEqual({ status: "invalid" });
  });

  // `absent` faria a plataforma pagar o turno de quem cadastrou a própria chave.
  it("cifra ilegível, ou copiada de outra organização, é inválida e nunca ausente", () => {
    expect(keyStateOf(rowOf({ tenantId: TENANT_B }))).toEqual({ status: "invalid" });
    expect(keyStateOf(rowOf({ encryptedSecret: "lixo" }))).toEqual({ status: "invalid" });
    env.CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    const other = rowOf();
    env.CREDENTIALS_ENCRYPTION_KEY = randomBytes(32).toString("base64");
    expect(keyStateOf(other)).toEqual({ status: "invalid" });
    expect(JSON.stringify(logError.mock.calls)).not.toContain(SECRET);
  });
});

describe("saveTenantKey", () => {
  const by = { actor: { id: TENANT_B } };

  it.each([
    ["invalid", "AI_KEY_REFUSED", 422],
    ["unavailable", "AI_KEY_UNCHECKED", 502],
  ] as const)("teste %s: nada é gravado, e o erro não traz a chave", async (keyCheck, code, status) => {
    const provider = fakeProvider([], { keyCheck });
    const error = await saveTenantKey(TENANT_A, provider, SECRET, by).catch((cause) => cause);

    expect(error).toMatchObject({ code, status });
    expect(inspect(error, { depth: 10 })).not.toContain(SECRET);
    expect(provider.keyChecks).toBe(1);
    expect(withTenant).not.toHaveBeenCalled();
  });

  it("teste que lança conta como não provado", async () => {
    const provider = fakeProvider([]);
    provider.validateKey = async () => {
      throw new Error(`falha com ${SECRET}`);
    };
    const error = await saveTenantKey(TENANT_A, provider, SECRET, by).catch((cause) => cause);

    expect(error).toMatchObject({ code: "AI_KEY_UNCHECKED" });
    expect(inspect(error, { depth: 10 })).not.toContain(SECRET);
    expect(withTenant).not.toHaveBeenCalled();
  });
});

it("a chave da plataforma nunca é marcada como inválida", async () => {
  await markKeyInvalid(fakeKey("platform"));
  expect(withTenant).not.toHaveBeenCalled();
});
