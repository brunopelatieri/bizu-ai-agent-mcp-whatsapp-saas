import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunPlan } from "@/lib/agents/compose";
import { agentError } from "@/lib/agents/errors";
import { assertMonthlyBudget, recheckRun } from "@/lib/agents/recheck";
import { addStep, finishRun, openRun } from "@/lib/agents/run-store";
import { type RunInput, startRun } from "@/lib/agents/runner";
import { testPlan } from "@/lib/agents/testing";
import { stopTree } from "@/lib/agents/tree";
import { loadAgentLimits, releaseRun } from "@/lib/agents/usage-store";
import { assertDailyBudget } from "@/lib/ai/budget";
import { AiError } from "@/lib/ai/errors";
import { type FakeTurn, fakeKey, fakeProvider, fakeResolved, providerError } from "@/lib/ai/testing";
import type { AgentRunEvent } from "@/lib/schemas/agent-runs";
import { TOOLS } from "@/lib/tools/catalog";
import { ok, refused } from "@/lib/tools/outcome";
import { runTool } from "@/lib/tools/registry";
import { testAccess } from "@/lib/tools/testing";
import type { DefinedTool } from "@/lib/tools/types";

/** Cada jeito de uma execução terminar, com o laço de verdade e sem banco. */

const env = vi.hoisted(() => ({
  AI_TURN_TIMEOUT_S: 5,
  AI_TURN_BUDGET_USD: 0.5,
  AI_MAX_STEPS: 8,
  AI_MAX_OUTPUT_TOKENS: 4096,
  KNOWLEDGE_ENABLED: true,
}));
const usage = vi.hoisted(() => ({
  assertDailyBudget: vi.fn(async () => {}),
  dailyBudgetReached: vi.fn(async () => false),
  openUsage: vi.fn(async (_input: object) => "uso-1"),
  saveUsageProgress: vi.fn(async () => {}),
  closeUsage: vi.fn(async () => {}),
  resolveFallback: vi.fn(async () => null),
  markKeyInvalid: vi.fn(async () => {}),
}));
const logError = vi.hoisted(() => vi.fn());
vi.mock("@/lib/env", () => ({ getEnv: () => env }));
vi.mock("@/api/log", () => ({ logError }));
vi.mock("@/lib/ai/run", async (original) => {
  const real = await original<typeof import("@/lib/ai/run")>();
  return { ...real, streamModel: real.createStreamModel(usage) };
});
vi.mock("@/lib/ai/budget", async (original) => ({
  ...(await original<object>()),
  assertDailyBudget: vi.fn(),
}));
vi.mock("@/lib/agents/recheck", () => ({ recheckRun: vi.fn(), assertMonthlyBudget: vi.fn() }));
vi.mock("@/lib/agents/run-store", () => ({ openRun: vi.fn(), addStep: vi.fn(), finishRun: vi.fn() }));
vi.mock("@/lib/agents/usage-store", () => ({ loadAgentLimits: vi.fn(), releaseRun: vi.fn() }));
vi.mock("@/lib/tools/registry", async (original) => ({
  ...(await original<object>()),
  runTool: vi.fn(),
}));

const claim = { tenantId: "t", period: "2026-12" };
const reading = TOOLS.find(({ name }) => name === "listar_etiquetas") as DefinedTool;
const writing = { ...reading, name: "criar_etiqueta", category: "write" } as DefinedTool;
const callTool = (name = reading.name): FakeTurn => ({ tools: [{ name }] });

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(assertDailyBudget).mockResolvedValue(undefined);
  vi.mocked(assertMonthlyBudget).mockResolvedValue(undefined);
  vi.mocked(loadAgentLimits).mockResolvedValue({ agents: 1, agent_runs_month: 5, agent_replies_month: 0, agent_triggers: 0 });
  vi.mocked(openRun).mockResolvedValue({ id: "exec-1", rootRunId: "exec-1", claim });
  vi.mocked(recheckRun).mockResolvedValue(testAccess());
  vi.mocked(finishRun).mockResolvedValue(true);
  vi.mocked(releaseRun).mockResolvedValue(undefined);
  vi.mocked(runTool).mockResolvedValue(ok({ total: 1 }));
  vi.mocked(addStep).mockImplementation(async (_run, { seq, content, ...step }) => ({
    open: true,
    step: {
      seq,
      kind: step.kind,
      status: step.status,
      toolName: step.toolName ?? null,
      toolTitle: null,
      toolCategory: step.toolCategory ?? null,
      errorCode: step.errorCode ?? null,
      durationMs: null,
      inputTokens: null,
      outputTokens: null,
      costMicroUsd: null,
      content,
    },
  }));
});

afterEach(() => {
  // Nem o pedido, nem as instruções, nem a chave chegam ao log.
  const logged = logError.mock.calls.flat().map(String).join();
  expect(logged).not.toMatch(/PEDIDO-SECRETO|INSTRUCOES|CONVERSA-SECRETA|chave-secreta/);
});

async function start(
  turns: FakeTurn[],
  changes: Partial<RunPlan> = {},
  input: RunInput = { text: "PEDIDO-SECRETO" },
) {
  const provider = fakeProvider(turns);
  const plan = testPlan(provider, changes);
  return { provider, plan, run: await startRun(plan, input) };
}

async function runAll(...args: Parameters<typeof start>) {
  const { provider, plan, run } = await start(...args);
  const events: AgentRunEvent[] = [];
  for await (const event of run.events) events.push(event);
  return { provider, plan, events, summary: await run.done };
}

const kinds = () => vi.mocked(addStep).mock.calls.map(([, { kind, status }]) => `${kind}:${status}`);
const finished = () => {
  expect(finishRun).toHaveBeenCalledTimes(1);
  return vi.mocked(finishRun).mock.calls[0]?.[1];
};

describe("execução que dá certo", () => {
  it("modelo, ferramenta, modelo: cada passo gravado na ordem, e o resumo soma tudo", async () => {
    const { events, summary, provider } = await runAll(
      [{ text: "Vou olhar.", ...callTool() }, { text: "Há uma etiqueta." }],
      { tools: [reading] },
    );

    expect(kinds()).toEqual(["model:ok", "tool:ok", "model:ok"]);
    expect(vi.mocked(addStep).mock.calls.map(([, { seq }]) => seq)).toEqual([1, 2, 3]);
    expect(events[0]).toMatchObject({ type: "start", runId: "exec-1" });
    expect(events.filter(({ type }) => type === "tool")).toHaveLength(1);
    expect(events.at(-1)).toEqual({ type: "end", run: summary });
    // A resposta é a do último passo, e não o que ele disse antes de consultar.
    expect(finished()).toMatchObject({ failure: null, output: "Há uma etiqueta." });
    // Duas chamadas de 100 e 10 tokens, a 1 e 10 milionésimos.
    expect(summary).toMatchObject({
      status: "succeeded",
      steps: 2,
      toolCalls: 1,
      inputTokens: 200,
      outputTokens: 20,
      costMicroUsd: 400,
    });
    expect(provider.calls).toHaveLength(2);
    expect(releaseRun).not.toHaveBeenCalled();
  });

  it("confere o acesso antes de cada passo e de cada ferramenta", async () => {
    await runAll([callTool(), { text: "Pronto." }], { tools: [reading] });

    // Dois passos e uma ferramenta.
    expect(vi.mocked(recheckRun).mock.calls.length).toBeGreaterThanOrEqual(3);
  });

  it("a ferramenta roda sempre em simulação, com a identidade da pessoa", async () => {
    vi.mocked(runTool).mockResolvedValue(refused("simulado", { ferramenta: writing.name }));
    await runAll([callTool(writing.name), { text: "Criaria a etiqueta." }], { tools: [writing] });

    const principal = vi.mocked(runTool).mock.calls[0]?.[2].principal;
    expect(principal).toMatchObject({
      via: "agent",
      viaId: "exec-1",
      dryRun: true,
      userId: "22222222-2222-4222-8222-222222222222",
      run: { runId: "exec-1", audience: "internal" },
    });
    expect(kinds()).toEqual(["model:ok", "tool:simulated", "model:ok"]);
    expect(vi.mocked(openRun).mock.calls[0]?.[1]).toMatchObject({ dryRun: true });
  });

  it("o histórico do teste vai antes do pedido", async () => {
    const { provider } = await runAll([{ text: "Oi." }], {}, {
      text: "agora",
      history: [
        { role: "user", text: "antes" },
        { role: "assistant", text: "resposta" },
      ],
    });

    const sent = JSON.stringify(provider.calls[0]?.options.prompt);
    expect(sent.indexOf("antes")).toBeLessThan(sent.indexOf("resposta"));
    expect(sent.indexOf("resposta")).toBeLessThan(sent.indexOf("agora"));
  });

  it("fechar a página não para a execução", async () => {
    const { run } = await start([callTool(), { text: "Pronto." }], { tools: [reading] });
    await run.events.cancel();

    expect(await run.done).toMatchObject({ status: "succeeded", steps: 2 });
  });
});

describe("antes de começar", () => {
  it.each([
    ["teto do dia", () => vi.mocked(assertDailyBudget).mockRejectedValue(new AiError("AI_BUDGET_REACHED")), "AI_BUDGET_REACHED"],
    ["teto do mês", () => vi.mocked(assertMonthlyBudget).mockRejectedValue(agentError("AGENT_MONTHLY_BUDGET_REACHED")), "AGENT_MONTHLY_BUDGET_REACHED"],
    ["cota do plano", () => vi.mocked(openRun).mockRejectedValue(agentError("PLAN_LIMIT_REACHED")), "PLAN_LIMIT_REACHED"],
    ["simultâneas", () => vi.mocked(openRun).mockRejectedValue(agentError("AGENT_BUSY")), "AGENT_BUSY"],
  ])("%s recusa sem chamar o modelo nem abrir uso", async (_name, arrange, code) => {
    arrange();
    const provider = fakeProvider([{ text: "não" }]);
    await expect(startRun(testPlan(provider), { text: "oi" })).rejects.toMatchObject({ code });

    expect(provider.calls).toHaveLength(0);
    expect(usage.openUsage).not.toHaveBeenCalled();
    expect(finishRun).not.toHaveBeenCalled();
  });

  it("com a chave da organização, nem cota nem teto em dinheiro", async () => {
    const provider = fakeProvider([{ text: "Oi." }]);
    const plan = testPlan(provider, {
      resolved: fakeResolved(provider, { key: fakeKey("tenant") }),
      limits: { maxSteps: 2, timeoutS: 30, budgetMicroUsd: 1n },
    });
    const run = await startRun(plan, { text: "oi" });

    expect(await run.done).toMatchObject({ status: "succeeded" });
    expect(assertDailyBudget).not.toHaveBeenCalled();
    expect(assertMonthlyBudget).not.toHaveBeenCalled();
    expect(vi.mocked(openRun).mock.calls[0]?.[1].monthlyLimit).toBeNull();
  });

  it("falha do provedor antes do primeiro pedaço: fecha o registro e devolve a vaga", async () => {
    const down = { throws: providerError(503) };
    await expect(start([down, down])).rejects.toMatchObject({ code: "AI_PROVIDER_UNAVAILABLE" });

    expect(finished()?.failure).toMatchObject({ status: "failed", code: "AI_PROVIDER_UNAVAILABLE" });
    expect(releaseRun).toHaveBeenCalledWith(claim);
  });

  it("acesso perdido antes da primeira chamada: responde a causa, sem gastar", async () => {
    vi.mocked(recheckRun).mockRejectedValue(agentError("AGENT_ACCESS_LOST"));
    const provider = fakeProvider([{ text: "não" }]);
    await expect(startRun(testPlan(provider), { text: "oi" })).rejects.toMatchObject({
      status: 403,
      code: "AGENT_ACCESS_LOST",
    });

    expect(provider.calls).toHaveLength(0);
    expect(finished()?.failure?.code).toBe("AGENT_ACCESS_LOST");
    expect(releaseRun).not.toHaveBeenCalled();
  });

  it("o Bizu não conseguiu conferir: falha fechada, e a vaga volta", async () => {
    vi.mocked(recheckRun).mockRejectedValue(new Error("banco fora"));
    await expect(start([{ text: "não" }])).rejects.toMatchObject({ code: "AGENT_CHECK_FAILED" });
    expect(finished()?.failure?.status).toBe("failed");
    expect(releaseRun).toHaveBeenCalledWith(claim);
  });
});

describe("paradas", () => {
  it("teto de passos: o último passo só responde", async () => {
    const { provider, summary } = await runAll(
      [callTool(), callTool(), { text: "Com o que tenho." }],
      { tools: [reading], limits: { maxSteps: 3, timeoutS: 30, budgetMicroUsd: 1_000_000n } },
    );

    expect(provider.calls.map(({ options }) => options.toolChoice?.type)).toEqual(["auto", "auto", "none"]);
    expect(summary).toMatchObject({ status: "succeeded", steps: 3 });
  });

  it("teto de chamadas: depois da 32ª, o passo seguinte só responde", async () => {
    const many = { tools: Array.from({ length: 33 }, () => ({ name: reading.name })) };
    const { provider } = await runAll([many, { text: "Chega." }], {
      tools: [reading],
      limits: { maxSteps: 8, timeoutS: 30, budgetMicroUsd: 1_000_000n },
    });

    expect(runTool).toHaveBeenCalledTimes(32);
    expect(provider.calls[1]?.options.toolChoice?.type).toBe("none");
  });

  it("teto da execução: para antes do passo seguinte, com o motivo certo", async () => {
    const { provider, summary } = await runAll([callTool(), { text: "não" }], {
      tools: [reading],
      limits: { maxSteps: 4, timeoutS: 30, budgetMicroUsd: 200n },
    });

    expect(provider.calls).toHaveLength(1);
    expect(summary).toMatchObject({ status: "budget", outcomeCode: "AGENT_BUDGET_REACHED", costMicroUsd: 200 });
  });

  it("teto do dia no meio: o motivo é o do dia", async () => {
    usage.dailyBudgetReached.mockResolvedValueOnce(true);
    const { summary } = await runAll([callTool(), { text: "não" }], { tools: [reading] });

    expect(summary).toMatchObject({ status: "budget", outcomeCode: "AI_BUDGET_REACHED" });
  });

  it("tempo limite", async () => {
    const { summary } = await runAll([{ text: "Começo", hang: true }], {
      limits: { maxSteps: 4, timeoutS: 0.2, budgetMicroUsd: 1_000_000n },
    });

    expect(summary).toMatchObject({ status: "timeout", outcomeCode: "AGENT_TIMEOUT" });
    expect(finished()?.output).toContain("Começo");
  });

  it("parada pela pessoa: corta o provedor e guarda o que já saiu", async () => {
    const { run } = await start([{ text: "Começo", hang: true }]);
    const reader = run.events.getReader();
    await reader.read();
    await reader.read();
    stopTree("exec-1");

    expect(await run.done).toMatchObject({ status: "cancelled", outcomeCode: "AGENT_STOPPED" });
    expect(finished()?.output).toContain("Começo");
    expect(releaseRun).not.toHaveBeenCalled();
  });

  it("perder o acesso entre o passo e a ferramenta: ela não roda", async () => {
    vi.mocked(recheckRun)
      .mockResolvedValueOnce(testAccess())
      .mockRejectedValue(agentError("AGENT_ACCESS_LOST"));
    const { provider, summary } = await runAll([callTool(), { text: "não" }], { tools: [reading] });

    expect(runTool).not.toHaveBeenCalled();
    expect(provider.calls).toHaveLength(1);
    expect(summary).toMatchObject({ status: "failed", outcomeCode: "AGENT_ACCESS_LOST", steps: 1 });
    // A chamada paga ficou no registro.
    expect(kinds()[0]).toBe("model:ok");
  });

  it("perder o acesso enquanto o modelo escreve: a conferência de 2 s corta", async () => {
    const { run } = await start([{ text: "Começo", hang: true }]);
    vi.mocked(recheckRun).mockRejectedValue(agentError("TENANT_READ_ONLY"));

    expect(await run.done).toMatchObject({ status: "failed", outcomeCode: "TENANT_READ_ONLY" });
  });

  it("sem registro não há execução: a falha ao gravar para tudo", async () => {
    vi.mocked(addStep).mockRejectedValue(new Error("banco fora"));
    const { provider, summary } = await runAll([callTool(), { text: "não" }], { tools: [reading] });

    expect(provider.calls).toHaveLength(1);
    expect(summary).toMatchObject({ status: "failed", outcomeCode: "AGENT_RECORD_FAILED" });
  });

  it("execução encerrada por fora (varredura) para no passo seguinte", async () => {
    const real = vi.mocked(addStep).getMockImplementation() as typeof addStep;
    vi.mocked(addStep).mockImplementation(async (...args) => ({ ...(await real(...args)), open: false }));
    const { summary } = await runAll([callTool(), { text: "não" }], { tools: [reading] });

    expect(summary).toMatchObject({ status: "interrupted", outcomeCode: "AGENT_INTERRUPTED" });
  });

  it("provedor cai no meio: erro do modelo, sem devolver a vaga", async () => {
    const { summary } = await runAll([{ text: "Começo", errorAfter: providerError(500) }]);

    expect(summary).toMatchObject({ status: "failed", outcomeCode: "AI_PROVIDER_UNAVAILABLE" });
    expect(releaseRun).not.toHaveBeenCalled();
  });

  it("resposta vazia é erro visível", async () => {
    const { summary } = await runAll([{ text: "" }]);
    expect(summary).toMatchObject({ status: "failed", outcomeCode: "AGENT_EMPTY_ANSWER" });
  });

  it("pedido maior que a janela do modelo não sai", async () => {
    const provider = fakeProvider([{ text: "não" }]);
    const plan = testPlan(provider, { instructions: "x".repeat(200_000) });

    await expect(startRun(plan, { text: "oi" })).rejects.toMatchObject({ code: "AI_CONTEXT_TOO_LONG" });
    expect(provider.calls).toHaveLength(0);
  });
});

it("o uso leva o propósito do modo e a execução", async () => {
  await runAll([{ text: "Oi." }]);
  await runAll([{ text: "Oi." }], { mode: "action" });

  expect(usage.openUsage.mock.calls.map(([input]) => input)).toMatchObject([
    { purpose: "playground", runId: "exec-1" },
    { purpose: "agent", runId: "exec-1" },
  ]);
});
