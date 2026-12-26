import type postgres from "postgres";
import { expect } from "vitest";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { type FakeTurn, fakeProvider } from "@/lib/ai/testing";
import type { AgentRunDetail, AgentRunEvent } from "@/lib/schemas/agent-runs";
import {
  addPerson,
  createAgentOrg,
  createTestModel,
  enableBody,
  jsonAs,
  publishAgent,
} from "./agent-helpers";
import { asPlatform } from "./billing-helpers";
import { uniquePhone } from "./phone-helpers";
import { call, createRole, type TestUser } from "./tenant-helpers";

/** Apoio dos testes de execução: o provedor de mentira, o pedido do teste e o que ficou no banco. */

/** `createTestModel` cadastra o modelo no provedor `alfa`; aqui entra o roteiro dele. */
export function script(turns: FakeTurn[]) {
  const provider = fakeProvider(turns, { id: "alfa" });
  setAiProvidersForTests([provider]);
  return provider;
}

export const play = (user: TestUser, agentId: string, body: object = {}) =>
  call("POST", `/api/agents/${agentId}/playground`, {
    cookie: user.cookie,
    body: { version: "active", input: "Quais clientes existem?", ...body },
  });

/** Lê o stream; `onEvent` age no meio dele. */
export async function eventsOf(
  response: Response,
  onEvent?: (event: AgentRunEvent) => Promise<void> | void,
) {
  if (response.status !== 200) expect(response.status, await response.clone().text()).toBe(200);
  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const decoder = new TextDecoder();
  const events: AgentRunEvent[] = [];
  let rest = "";

  for (;;) {
    const { done, value } = await reader.read();
    if (done) return events;
    const lines = (rest + decoder.decode(value, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) {
      const event = JSON.parse(line) as AgentRunEvent;
      events.push(event);
      await onEvent?.(event);
    }
  }
}

export function endOf(events: AgentRunEvent[]) {
  const last = events.at(-1);
  if (last?.type !== "end") throw new Error("o stream acabou sem o fim");
  return last.run;
}

export const runOnce = async (...args: Parameters<typeof play>) =>
  endOf(await eventsOf(await play(...args)));

export async function detailOf(user: TestUser, runId: string) {
  const response = await call("GET", `/api/agents/runs/${runId}`, { cookie: user.cookie });
  expect(response.status).toBe(200);
  return (await jsonAs<{ run: AgentRunDetail }>(response)).run;
}

export const codeOf = async (response: Response) => [
  response.status,
  (await jsonAs<{ code?: string }>(response)).code,
];

export const runsOf = (owner: postgres.Sql, tenantId: string) =>
  asPlatform(
    owner,
    (tx) => tx<
      { id: string; status: string; outcome_code: string | null; input: string | null; output: string | null }[]
    >`select id, status, outcome_code, input, output from agent_run where tenant_id = ${tenantId}
      order by created_at`,
  );

export const usedRuns = async (owner: postgres.Sql, tenantId: string) => {
  const [row] = await asPlatform(
    owner,
    (tx) => tx<{ runs: number }[]>`select runs from agent_usage_month where tenant_id = ${tenantId}`,
  );
  return row?.runs ?? 0;
};

/** Organização que roda agentes e lê clientes, com um agente publicado e um cliente. */
export async function runningOrg(
  owner: postgres.Sql,
  { runs = 100, ...definition }: { runs?: number } & Parameters<typeof publishAgent>[2] = {},
) {
  const model = await createTestModel();
  const { boss, tenantId } = await createAgentOrg(owner, {
    limits: { agents: 10, agent_runs_month: runs },
    features: ["agents", "knowledge"],
  });
  const ceiling = await call("PUT", "/api/agents/settings", {
    cookie: boss.cookie,
    body: {
      toolSets: ["basico", "clientes", "conhecimento"],
      personalDataEnabled: true,
      identity: enableBody().identity,
    },
  });
  expect(ceiling.status, await ceiling.clone().text()).toBe(200);

  const created = await call("POST", "/api/customers", {
    cookie: boss.cookie,
    body: { name: "Ana Souza", phone: uniquePhone() },
  });
  expect(created.status).toBe(201);
  const { customer } = await jsonAs<{ customer: { id: string } }>(created);
  const agent = await publishAgent(boss, model, { toolSets: ["clientes"], ...definition });

  return { boss, tenantId, model, agentId: agent.id, customerId: customer.id };
}

export type RunningOrg = Awaited<ReturnType<typeof runningOrg>>;

/** Uma pessoa com o papel próprio e só as permissões pedidas. */
export async function personWith(owner: postgres.Sql, boss: TestUser, tenantId: string, permissions: string[]) {
  const name = `papel-${crypto.randomUUID().slice(0, 8)}`;
  await createRole(boss, name, permissions);

  return addPerson(owner, tenantId, name);
}
