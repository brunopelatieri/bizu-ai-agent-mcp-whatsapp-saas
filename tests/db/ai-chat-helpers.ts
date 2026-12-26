import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { expect } from "vitest";
import { withPlatformScope } from "@/db/rls";
import { aiModel } from "@/db/schema";
import { resetCatalogCache } from "@/lib/ai/catalog";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { type FakeTurn, fakeProvider } from "@/lib/ai/testing";
import type { AiSettings, AiThreadDetail } from "@/lib/schemas/ai-chat";
import { clearAi, overrideEnv, tenantWithLimit, TEST_MODEL } from "./ai-helpers";
import { addMember, call, createTenant, createUser, type TestUser } from "./tenant-helpers";

/**
 * Apoio dos testes do assistente. Tudo pela API, sem importar `src/lib/ai-chat/`: o módulo sai apagando
 * a pasta, e estes arquivos continuam compilando.
 */

export const PASSWORD = "Senha-forte-123";

/** Provedor de mentira com o roteiro dado, e chave e taxa de teste. Devolve o provedor. */
export function script(turns: FakeTurn[]) {
  const provider = fakeProvider(turns);
  setAiProvidersForTests([provider]);
  return provider;
}

export const chatEnv = (values: Parameters<typeof overrideEnv>[0] = {}) =>
  overrideEnv({ AI_OPENROUTER_API_KEY: "chave-de-teste", AI_RATE_PER_MIN: 1000, ...values });

export async function insertModel(values: Partial<typeof aiModel.$inferInsert> = {}) {
  const [row] = await withPlatformScope("teste", (tx) =>
    tx
      .insert(aiModel)
      .values({
        provider: "fake",
        modelId: `${TEST_MODEL}${randomUUID()}`,
        label: "Modelo de teste",
        contextTokens: 32_000,
        maxOutputTokens: 4_096,
        inputUsdPerMtok: "1",
        outputUsdPerMtok: "10",
        ...values,
      })
      .returning(),
  );
  resetCatalogCache();
  if (!row) throw new Error("modelo não criado");
  return row;
}

/** O modelo de teste vira o padrão; `clearAi(antes)` devolve a marca. */
export async function defaultTestModel(values: Partial<typeof aiModel.$inferInsert> = {}) {
  await withPlatformScope("teste", (tx) => tx.update(aiModel).set({ isDefault: false }));
  return insertModel({ isDefault: true, label: "Modelo padrão", ...values });
}

export const settingsOf = async (cookie: string) =>
  (await (await call("GET", "/api/ai/settings", { cookie })).json()) as AiSettings;

export async function enableChat(ownerCookie: string, changes: Record<string, unknown> = {}) {
  const { terms } = await settingsOf(ownerCookie);
  const response = await call("PUT", "/api/ai/settings", {
    cookie: ownerCookie,
    body: {
      enabled: true,
      acceptTerms: terms.version,
      identity: { password: PASSWORD },
      ...changes,
    },
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

export async function acceptNotice(cookie: string) {
  const config = (await (await call("GET", "/api/ai/config", { cookie })).json()) as {
    notice: { version: string };
  };
  const response = await call("POST", "/api/ai/notice", {
    cookie,
    body: { version: config.notice.version },
  });
  expect(response.status, await response.clone().text()).toBe(200);
}

export type ChatTenant = { tenantId: string; owner: TestUser; member: TestUser };

/** Organização no plano, com o chat ligado e o aviso aceito pelo owner e por um membro. */
export async function chatTenant(sql: postgres.Sql, limit: number | null = 1000): Promise<ChatTenant> {
  const owner = await createUser(sql);
  const tenantId = (await createTenant(owner)).id;
  const member = await createUser(sql);
  await addMember(sql, tenantId, member, "member");
  await tenantWithLimit(sql, tenantId, limit);
  await enableChat(owner.cookie);
  await acceptNotice(owner.cookie);
  await acceptNotice(member.cookie);
  return { tenantId, owner, member };
}

export const send = (cookie: string, threadId: string, text = "Olá", extra: object = {}) =>
  call("POST", "/api/ai/chat", {
    cookie,
    body: { threadId, kind: "message", message: { text }, ...extra },
  });

export const continueTurn = (cookie: string, threadId: string) =>
  call("POST", "/api/ai/chat", { cookie, body: { threadId, kind: "continue" } });

export type Chunk = { type: string; [key: string]: unknown };

/** Lê o SSE até o fim. */
export async function chunksOf(response: Response): Promise<Chunk[]> {
  const body = await response.text();
  return body
    .split("\n\n")
    .map((line) => line.replace(/^data: /, "").trim())
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as Chunk);
}

export const textIn = (chunks: Chunk[]) =>
  chunks
    .filter(({ type }) => type === "text-delta")
    .map(({ delta }) => delta)
    .join("");

export async function threadOf(cookie: string, id: string): Promise<AiThreadDetail> {
  const response = await call("GET", `/api/ai/threads/${id}`, { cookie });
  expect(response.status).toBe(200);
  return (await response.json()) as AiThreadDetail;
}

/** Espera o turno terminar no servidor, como a tela faz ao reabrir. */
export async function settledThread(cookie: string, id: string): Promise<AiThreadDetail> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const thread = await threadOf(cookie, id);
    if (!thread.activeTurn) return thread;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("o turno não terminou");
}

export const codeOf = async (response: Response) =>
  ((await response.json()) as { code?: string }).code;

export async function endChat(defaultModelId: string | null) {
  setAiProvidersForTests(undefined);
  await clearAi(defaultModelId);
}
