import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { expect } from "vitest";
import { withPlatformScope } from "@/db/rls";
import { aiModel } from "@/db/schema";
import { AGENT_TERMS_VERSION } from "@/lib/agents/terms";
import { resetCatalogCache } from "@/lib/ai/catalog";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { fakeProvider } from "@/lib/ai/testing";
import type { AgentDefinition, AgentDetail } from "@/lib/schemas/agent";
import { TEST_MODEL } from "./ai-helpers";
import { bodyOf, createPlanRow, ensureSubscription } from "./billing-helpers";
import { PASSWORD } from "./security-helpers";
import { addMember, call, createTenant, createUser, type TestUser } from "./tenant-helpers";

/** Apoio dos testes do cadastro de agentes. */

type PlanOptions = { limits?: Record<string, number>; features?: string[] };

export async function setPlan(
  owner: postgres.Sql,
  tenantId: string,
  { limits = { agents: 10 }, features = ["agents"] }: PlanOptions = {},
) {
  const plan = await createPlanRow(owner, { isFree: false, limits, features });
  await ensureSubscription(owner, tenantId, plan.id);
}

export const enableBody = () => ({
  enabled: true,
  acceptTermsVersion: AGENT_TERMS_VERSION,
  identity: { password: PASSWORD },
});

/** Organização com o plano pedido e, por padrão, os agentes ligados pelo proprietário. */
export async function createAgentOrg(
  owner: postgres.Sql,
  { enabled = true, ...plan }: PlanOptions & { enabled?: boolean } = {},
) {
  const boss = await createUser(owner);
  const tenantId = (await createTenant(boss)).id;
  await setPlan(owner, tenantId, plan);

  if (enabled) {
    const response = await call("PUT", "/api/agents/settings", {
      cookie: boss.cookie,
      body: enableBody(),
    });
    expect(response.status, (await bodyOf(response)).error).toBe(200);
  }

  return { boss, tenantId };
}

export async function addPerson(owner: postgres.Sql, tenantId: string, role: string) {
  const person = await createUser(owner);
  await addMember(owner, tenantId, person, role);

  return person;
}

/** Um modelo do catálogo que pode rodar, sem tocar no padrão do banco. */
/** O corpo da resposta no formato que o teste espera. */
export async function jsonAs<T>(response: Response) {
  return (await response.clone().json()) as T;
}

export async function createTestModel() {
  setAiProvidersForTests([fakeProvider([], { id: "alfa" })]);
  const modelId = `${TEST_MODEL}${randomUUID()}`;
  await withPlatformScope("teste", (tx) =>
    tx.insert(aiModel).values({
      provider: "alfa",
      modelId,
      label: "Modelo de teste",
      capabilities: ["tools"],
      contextTokens: 32_000,
      maxOutputTokens: 4_096,
      inputUsdPerMtok: "0.100000",
      outputUsdPerMtok: "0.500000",
    }),
  );
  resetCatalogCache();

  return `alfa:${modelId}`;
}

export async function createAgent(user: TestUser, name = "Agente de teste") {
  const response = await call("POST", "/api/agents", { cookie: user.cookie, body: { name } });
  const body = await bodyOf(response);
  expect(response.status, body.error).toBe(201);

  return body.id as string;
}

export async function readAgent(user: TestUser, id: string) {
  const response = await call("GET", `/api/agents/${id}`, { cookie: user.cookie });
  const body = await bodyOf(response);
  expect(response.status, body.error).toBe(200);

  return body.agent as AgentDetail;
}

/** Grava o rascunho com as mudanças, sobre o que está gravado. */
export async function saveDraft(user: TestUser, id: string, changes: Partial<AgentDefinition>) {
  const { draft } = await readAgent(user, id);
  if (!draft) throw new Error("sem rascunho");

  return call("PUT", `/api/agents/${id}/draft`, {
    cookie: user.cookie,
    body: {
      definition: { ...draft.definition, ...changes },
      draftUpdatedAt: draft.updatedAt,
    },
  });
}

export async function previewOf(user: TestUser, id: string) {
  const response = await call("GET", `/api/agents/${id}/publish/preview`, { cookie: user.cookie });
  const body = await bodyOf(response);
  expect(response.status, body.error).toBe(200);

  return body.preview as { definitionHash: string; issues: Array<{ code: string; level: string }> };
}

export async function publish(user: TestUser, id: string) {
  const { definitionHash } = await previewOf(user, id);

  return call("POST", `/api/agents/${id}/publish`, {
    cookie: user.cookie,
    body: { definitionHash },
  });
}

/** Rascunho pronto para publicar e publicado; devolve a versão. */
export async function publishAgent(
  user: TestUser,
  model: string,
  { name, ...changes }: Partial<AgentDefinition> & { name?: string } = {},
) {
  const id = await createAgent(user, name);
  const saved = await saveDraft(user, id, { instructions: "Responda com educação.", model, ...changes });
  expect(saved.status, (await bodyOf(saved)).error).toBe(200);
  const response = await publish(user, id);
  const body = await bodyOf(response);
  expect(response.status, JSON.stringify(body)).toBe(200);

  return { id, version: body.version as { id: string; number: number } };
}
