import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withTenant } from "@/db/rls";
import { aiMessage, aiUsage } from "@/db/schema";
import { providerError } from "@/lib/ai/testing";
import { monthlyMessagesUsed } from "@/lib/ai/usage-store";
import type { AiChatConfig } from "@/lib/schemas/ai-chat";
import {
  acceptNotice,
  type ChatTenant,
  chatEnv,
  chatTenant,
  chunksOf,
  codeOf,
  continueTurn,
  defaultTestModel,
  enableChat,
  endChat,
  insertModel,
  script,
  send,
  settledThread,
  textIn,
  threadOf,
} from "./ai-chat-helpers";
import { asPlatform } from "./billing-helpers";
import { currentDefaultModel, overrideEnv, removeTenants, tenantWithLimit } from "./ai-helpers";
import { createTenantRow } from "./channels-helpers";
import { addMember, call, connectOwner, signIn } from "./tenant-helpers";

/** O motor do turno, pela API e com o Postgres de verdade: trava, vaga, parada, abandono e gravação. */

let owner: postgres.Sql;
let team: ChatTenant;
let previousDefault: string | null;
let restoreEnv = () => {};

beforeAll(async () => {
  owner = connectOwner();
  previousDefault = await currentDefaultModel();
  await endChat(null);
  await defaultTestModel();
  restoreEnv = chatEnv();
  team = await chatTenant(owner);
}, 60_000);

beforeEach(() => tenantWithLimit(owner, team.tenantId, 1000));

afterEach(async () => {
  await asPlatform(owner, (tx) => tx`delete from ai_thread where tenant_id = ${team.tenantId}`);
  await asPlatform(owner, (tx) => tx`delete from ai_usage_month where tenant_id = ${team.tenantId}`);
});

afterAll(async () => {
  restoreEnv();
  await endChat(previousDefault);
  await removeTenants(owner, [team.tenantId]);
  await owner.end();
});

const used = () => monthlyMessagesUsed(team.tenantId);

const setThread = (id: string, changes: Record<string, unknown>) =>
  asPlatform(owner, (tx) => tx`update ai_thread set ${tx(changes)} where id = ${id}`);

const removeTenantRow = (id: string) =>
  asPlatform(owner, (tx) => tx`delete from organization where id = ${id}`);

const waitFor = async (check: () => Promise<boolean> | boolean) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("a espera acabou");
};

describe("um turno do começo ao fim", () => {
  it("transmite, grava a pergunta e a resposta, conta uma mensagem e solta a conversa", async () => {
    const provider = script([{ text: "Olá, tudo bem?", reasoning: "RACIOCINIO-SECRETO" }]);
    const id = randomUUID();
    const response = await send(team.member.cookie, id, "Bom\ndia  a todos");

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("x-accel-buffering")).toBe("no");
    const raw = await response.clone().text();
    const chunks = await chunksOf(response);
    expect(textIn(chunks)).toBe("Olá, tudo bem?");
    expect(raw).not.toContain("RACIOCINIO");
    expect(raw).not.toContain("reasoning");
    expect(raw).not.toContain("providerMetadata");

    const detail = await settledThread(team.member.cookie, id);
    expect(detail.thread).toMatchObject({ title: "Bom dia a todos", messageCount: 2, writable: true });
    expect(detail.messages.map(({ role, status, seq }) => [role, status, seq])).toEqual([
      ["user", "complete", 1],
      ["assistant", "complete", 2],
    ]);
    expect(detail.messages[1]).toMatchObject({ modelLabel: "Modelo padrão", errorCode: null });
    expect(chunks.find(({ type }) => type === "start")).toMatchObject({
      messageId: detail.messages[1]?.id,
      messageMetadata: { modelLabel: "Modelo padrão", fallback: false },
    });
    expect(JSON.stringify(detail)).not.toContain("RACIOCINIO");
    expect(await used()).toBe(1);

    const [usage] = await withTenant(team.tenantId, (tx) => tx.select().from(aiUsage));
    expect(usage).toMatchObject({ threadId: id, userId: team.member.id, outcome: "ok" });
    // O sistema recebeu a organização e o papel, nunca o nome nem o e-mail da pessoa.
    const prompt = JSON.stringify(provider.calls[0]?.options.prompt);
    expect(prompt).toContain("Clínica Teste");
    expect(prompt).not.toContain(team.member.email);
    expect(prompt).not.toContain("Pessoa Teste");
  });

  it("a segunda pergunta leva a primeira, lida do banco", async () => {
    const provider = script([{ text: "Primeira." }, { text: "Segunda." }]);
    const id = randomUUID();
    await chunksOf(await send(team.member.cookie, id, "um"));
    await settledThread(team.member.cookie, id);
    await chunksOf(await send(team.member.cookie, id, "dois"));

    const texts = (provider.calls[1]?.options.prompt ?? [])
      .filter(({ role }) => role !== "system")
      .map(({ role, content }) => [role, (content as Array<{ text: string }>)[0]?.text]);
    expect(texts).toEqual([
      ["user", "um"],
      ["assistant", "Primeira."],
      ["user", "dois"],
    ]);
  });

  it("corpo com campo a mais é 400 e nada é gravado", async () => {
    script([]);
    for (const extra of [
      { messages: [] },
      { system: "x" },
      { tools: {} },
      { model: "x" },
      { tenantId: randomUUID() },
      { userId: randomUUID() },
    ]) {
      const id = randomUUID();
      expect((await send(team.member.cookie, id, "oi", extra)).status).toBe(400);
      expect((await call("GET", `/api/ai/threads/${id}`, { cookie: team.member.cookie })).status).toBe(404);
    }
    expect(await used()).toBe(0);
  });

  it("caractere nulo no texto não derruba o pedido", async () => {
    script([{ text: "ok\u0000 certo" }]);
    const id = randomUUID();
    expect((await send(team.member.cookie, id, "a\u0000b")).status).toBe(200);
    const { messages } = await settledThread(team.member.cookie, id);
    expect(messages.map(({ status }) => status)).toEqual(["complete", "complete"]);
  });
});

describe("turno único", () => {
  it("dois pedidos ao mesmo tempo na mesma conversa: um passa, o outro é 409", async () => {
    script([{ text: "oi", delayMs: 50 }, { text: "oi" }]);
    const id = randomUUID();
    const answers = await Promise.all([
      send(team.member.cookie, id, "a"),
      send(team.member.cookie, id, "b"),
    ]);

    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    const refused = answers.find(({ status }) => status === 409) as Response;
    expect(await codeOf(refused)).toBe("AI_THREAD_BUSY");
    const { messages } = await settledThread(team.member.cookie, id);
    expect(messages).toHaveLength(2);
    expect(await used()).toBe(1);
  });

  it("dez conversas em paralelo: só duas passam, e as recusadas não deixam rastro", async () => {
    script(Array.from({ length: 10 }, () => ({ text: "oi", hang: true })));
    const ids = Array.from({ length: 10 }, () => randomUUID());
    const answers = await Promise.all(ids.map((id) => send(team.member.cookie, id)));

    expect(answers.filter(({ status }) => status === 200)).toHaveLength(2);
    expect(answers.filter(({ status }) => status === 409)).toHaveLength(8);
    expect(await used()).toBe(2);
    const list = (await (
      await call("GET", "/api/ai/threads", { cookie: team.member.cookie })
    ).json()) as { threads: unknown[] };
    expect(list.threads).toHaveLength(2);

    // Outra pessoa da mesma organização não é afetada.
    const other = await send(team.owner.cookie, randomUUID());
    expect(other.status).toBe(200);

    for (const [index, { status }] of answers.entries()) {
      if (status !== 200) continue;
      await call("POST", `/api/ai/threads/${ids[index]}/stop`, { cookie: team.member.cookie });
      await settledThread(team.member.cookie, ids[index] as string);
    }
  });

  it("o limite de dois é da pessoa em todas as organizações dela", async () => {
    const second = await createTenantRow(owner, "ia-segunda");
    await addMember(owner, second, team.owner, "owner");
    script([{ text: "a", hang: true }, { text: "b", hang: true }]);
    await tenantWithLimit(owner, second, 10);
    // De volta à primeira: duas em curso nela.
    await call("POST", "/api/tenant/active", { cookie: team.owner.cookie, body: { tenantId: team.tenantId } });
    const ids = [randomUUID(), randomUUID()];
    for (const id of ids) expect((await send(team.owner.cookie, id)).status).toBe(200);

    await call("POST", "/api/tenant/active", { cookie: team.owner.cookie, body: { tenantId: second } });
    await enableChat(team.owner.cookie);
    await acceptNotice(team.owner.cookie);
    const refused = await send(team.owner.cookie, randomUUID());
    expect(refused.status).toBe(409);
    expect(await codeOf(refused)).toBe("AI_THREAD_BUSY");

    await call("POST", "/api/tenant/active", { cookie: team.owner.cookie, body: { tenantId: team.tenantId } });
    for (const id of ids) {
      await call("POST", `/api/ai/threads/${id}/stop`, { cookie: team.owner.cookie });
      await settledThread(team.owner.cookie, id);
    }
    await removeTenantRow(second);
  });

  it("conversa arquivada ou cheia não recebe pergunta", async () => {
    script([{ text: "oi" }]);
    const id = randomUUID();
    await chunksOf(await send(team.member.cookie, id));
    await settledThread(team.member.cookie, id);

    await setThread(id, { message_count: 500 });
    expect(await codeOf(await send(team.member.cookie, id))).toBe("AI_THREAD_FULL");
    expect((await threadOf(team.member.cookie, id)).thread.writable).toBe(false);

    await setThread(id, { message_count: 2, status: "archived" });
    expect(await codeOf(await send(team.member.cookie, id))).toBe("AI_THREAD_FULL");
    expect(await used()).toBe(1);
  });
});

describe("parada e abandono", () => {
  it("parar grava o que saiu, solta a conversa e não devolve a vaga", async () => {
    script([{ text: "parte da resposta", hang: true }]);
    const id = randomUUID();
    const response = await send(team.member.cookie, id);
    const reading = chunksOf(response);
    await waitFor(async () => (await threadOf(team.member.cookie, id)).activeTurn);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const stop = await call("POST", `/api/ai/threads/${id}/stop`, { cookie: team.member.cookie });
    expect(await stop.json()).toEqual({ stopped: true });
    await reading;

    const { messages } = await settledThread(team.member.cookie, id);
    expect(messages[1]).toMatchObject({ status: "stopped", errorCode: null });
    expect(JSON.stringify(messages[1]?.parts)).toContain("parte da resposta");
    expect(await used()).toBe(1);

    // De novo, sem turno em curso.
    const again = await call("POST", `/api/ai/threads/${id}/stop`, { cookie: team.member.cookie });
    expect(await again.json()).toEqual({ stopped: false });
  });

  it("pedido de parada que chegou por outro processo é visto no banco", async () => {
    script([{ text: "parte", hang: true }]);
    const id = randomUUID();
    const reading = chunksOf(await send(team.member.cookie, id));
    await setThread(id, { stop_requested_at: new Date() });
    await reading;

    expect((await settledThread(team.member.cookie, id)).messages[1]?.status).toBe("stopped");
  });

  it("fechar o navegador no meio não interrompe: a resposta fica completa", async () => {
    script([{ text: "uma resposta inteira que segue sozinha", delayMs: 20 }]);
    const id = randomUUID();
    const response = await send(team.member.cookie, id);
    const reader = response.body?.getReader();
    await reader?.read();
    await reader?.cancel();

    const { messages } = await settledThread(team.member.cookie, id);
    expect(messages[1]?.status).toBe("complete");
    expect(JSON.stringify(messages[1]?.parts)).toContain("uma resposta inteira que segue sozinha");
  });

  it("turno vencido é solto na leitura e marcado como interrompido", async () => {
    script([{ text: "oi" }, { text: "de novo" }]);
    const id = randomUUID();
    await chunksOf(await send(team.member.cookie, id));
    await settledThread(team.member.cookie, id);
    const crash = async () => {
      await setThread(id, {
        active_turn_id: randomUUID(),
        active_turn_at: new Date(Date.now() - 3_600_000),
      });
      await asPlatform(
        owner,
        (tx) => tx`update ai_message set status = 'streaming' where thread_id = ${id} and seq = 2`,
      );
    };

    await crash();
    const detail = await threadOf(team.member.cookie, id);
    expect(detail.activeTurn).toBe(false);
    expect(detail.messages[1]).toMatchObject({ status: "error", errorCode: "AI_INTERRUPTED" });

    // Também sem leitura no meio: a pergunta seguinte toma a conversa.
    await crash();
    expect((await send(team.member.cookie, id, "e agora?")).status).toBe(200);
    const after = await settledThread(team.member.cookie, id);
    expect(after.messages.map(({ status }) => status)).toEqual([
      "complete",
      "error",
      "complete",
      "complete",
    ]);
  });

  it("turno vencido que acorda não solta nem sobrescreve o turno que veio depois", async () => {
    script([{ text: "atrasada", hang: true }]);
    const id = randomUUID();
    const reading = chunksOf(await send(team.member.cookie, id));
    const newer = randomUUID();
    await setThread(id, { active_turn_id: newer, active_turn_at: new Date() });
    await reading;
    await new Promise((resolve) => setTimeout(resolve, 200));

    const [row] = await asPlatform(
      owner,
      (tx) => tx`select active_turn_id from ai_thread where id = ${id}`,
    );
    expect(row?.active_turn_id).toBe(newer);
    const [message] = await withTenant(team.tenantId, (tx) =>
      tx.select().from(aiMessage).orderBy(aiMessage.seq).offset(1),
    );
    expect(message?.status).toBe("streaming");
  });

  it("apagar a conversa no meio do turno para a resposta e não deixa mensagem", async () => {
    script([{ text: "parte", hang: true }]);
    const id = randomUUID();
    const reading = chunksOf(await send(team.member.cookie, id));
    const removed = await call("DELETE", `/api/ai/threads/${id}`, { cookie: team.member.cookie });
    expect(removed.status).toBe(200);
    await reading;

    const rows = await withTenant(team.tenantId, (tx) => tx.select().from(aiMessage));
    expect(rows).toEqual([]);
  });
});

describe("a vaga da mensagem", () => {
  it("volta quando o provedor falha antes de responder; a pergunta fica, com o código", async () => {
    script([{ throws: providerError(400) }]);
    const id = randomUUID();
    const response = await send(team.member.cookie, id);

    expect(response.status).toBeGreaterThanOrEqual(500);
    const body = await response.text();
    expect(body).not.toContain("CONVERSA-SECRETA");
    expect(await used()).toBe(0);
    const { messages, activeTurn } = await threadOf(team.member.cookie, id);
    expect(activeTurn).toBe(false);
    expect(messages[1]).toMatchObject({ status: "error", parts: [] });
    expect(messages[1]?.errorCode).toMatch(/^AI_/);
  });

  it("não volta quando a resposta quebra no meio, e o erro do provedor não vaza", async () => {
    script([{ text: "começo", errorAfter: providerError(500, "SEGREDO-DO-PROVEDOR") }]);
    const id = randomUUID();
    const chunks = await chunksOf(await send(team.member.cookie, id));

    const error = chunks.find(({ type }) => type === "error");
    expect(JSON.parse(String(error?.errorText))).toMatchObject({ code: expect.stringMatching(/^AI_/) });
    expect(JSON.stringify(chunks)).not.toMatch(/SEGREDO|CONVERSA-SECRETA/);
    const { messages } = await settledThread(team.member.cookie, id);
    expect(messages[1]?.status).toBe("error");
    expect(JSON.stringify(messages[1]?.parts)).toContain("começo");
    expect(await used()).toBe(1);
  });

  it("cota no fim: a recusa não grava conversa nem chama o provedor", async () => {
    await tenantWithLimit(owner, team.tenantId, 1);
    const provider = script([{ text: "oi" }]);
    const first = randomUUID();
    await chunksOf(await send(team.member.cookie, first));
    await settledThread(team.member.cookie, first);

    const second = randomUUID();
    const refused = await send(team.member.cookie, second);
    expect(refused.status).toBe(403);
    expect(await codeOf(refused)).toBe("PLAN_LIMIT_REACHED");
    expect((await call("GET", `/api/ai/threads/${second}`, { cookie: team.member.cookie })).status).toBe(404);
    // Na conversa que já existe, a recusa a deixa livre e sem pergunta órfã.
    expect((await send(team.member.cookie, first)).status).toBe(403);
    const detail = await threadOf(team.member.cookie, first);
    expect(detail.activeTurn).toBe(false);
    expect(detail.messages).toHaveLength(2);
    expect(provider.calls).toHaveLength(1);
  });

  it("vinte pessoas disputando cinco vagas não passam de cinco", async () => {
    await tenantWithLimit(owner, team.tenantId, 5);
    script(Array.from({ length: 20 }, () => ({ text: "oi" })));
    // Sequencial por pessoa por causa do limite de dois; paralelo entre pares.
    const statuses: number[] = [];
    for (let round = 0; round < 5; round += 1) {
      const answers = await Promise.all(
        [team.member, team.owner].flatMap(({ cookie }) =>
          [0, 1].map(async () => {
            const response = await send(cookie, randomUUID());
            await response.text();
            return response.status;
          }),
        ),
      );
      statuses.push(...answers);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    expect(statuses.filter((status) => status === 200)).toHaveLength(5);
    expect(await used()).toBe(5);
  });
});

describe("continuação", () => {
  const answered = async () => {
    const id = randomUUID();
    await chunksOf(await send(team.member.cookie, id));
    await settledThread(team.member.cookie, id);
    return id;
  };

  it("sem pendência gravada pelo servidor é recusada: o corpo não decide que é continuação", async () => {
    const provider = script([{ text: "oi" }]);
    const id = await answered();

    const refused = await continueTurn(team.member.cookie, id);
    expect(refused.status).toBe(409);
    expect(await codeOf(refused)).toBe("AI_NOTHING_TO_CONTINUE");
    expect((await continueTurn(team.member.cookie, randomUUID())).status).toBe(404);
    expect(provider.calls).toHaveLength(1);
  });

  it("com pendência: não gasta vaga, segue na mesma mensagem e vale uma vez só", async () => {
    script([{ text: "Primeira parte." }, { text: "Segunda parte." }]);
    const id = await answered();
    await setThread(id, { pending_continue: true });

    const answers = await Promise.all([
      continueTurn(team.member.cookie, id),
      continueTurn(team.member.cookie, id),
    ]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);

    const { messages } = await settledThread(team.member.cookie, id);
    expect(messages).toHaveLength(2);
    expect(JSON.stringify(messages[1]?.parts)).toContain("Primeira parte.");
    expect(JSON.stringify(messages[1]?.parts)).toContain("Segunda parte.");
    expect(await used()).toBe(1);
    expect((await continueTurn(team.member.cookie, id)).status).toBe(409);
  });

  it("a sexta seguida é recusada, e mensagem nova zera a conta", async () => {
    script([{ text: "oi" }, { text: "nova" }]);
    const id = await answered();
    await setThread(id, { pending_continue: true, continue_count: 5 });

    const refused = await continueTurn(team.member.cookie, id);
    expect(refused.status).toBe(409);
    expect(await codeOf(refused)).toBe("AI_CONTINUE_LIMIT");

    await chunksOf(await send(team.member.cookie, id, "segue"));
    await settledThread(team.member.cookie, id);
    const [row] = await asPlatform(
      owner,
      (tx) => tx`select continue_count, pending_continue from ai_thread where id = ${id}`,
    );
    expect(row).toMatchObject({ continue_count: 0, pending_continue: false });
  });
});

describe("autoridade relida durante o turno", () => {
  const cutBy = async (what: () => Promise<unknown>, undo: () => Promise<unknown>) => {
    script([{ text: "parte", hang: true }]);
    const id = randomUUID();
    const reading = chunksOf(await send(team.member.cookie, id));
    await what();
    await reading;
    await undo();

    const [message] = await asPlatform(
      owner,
      (tx) => tx`select status from ai_message where thread_id = ${id} and seq = 2`,
    );
    return message?.status;
  };

  it("chat desligado no meio para a resposta", async () => {
    const set = (enabled: boolean) =>
      asPlatform(
        owner,
        (tx) => tx`update ai_tenant_setting set enabled = ${enabled} where tenant_id = ${team.tenantId}`,
      );
    expect(await cutBy(() => set(false), () => set(true))).toBe("stopped");
  });

  it("plano sem a feature no meio para a resposta", async () => {
    expect(
      await cutBy(
        () => tenantWithLimit(owner, team.tenantId, 1000, { features: [] }),
        () => tenantWithLimit(owner, team.tenantId, 1000),
      ),
    ).toBe("stopped");
  });

  it("organização em somente leitura no meio para a resposta", async () => {
    const mode = (value: string) =>
      asPlatform(
        owner,
        (tx) => tx`update organization set access_mode = ${value} where id = ${team.tenantId}`,
      );
    expect(await cutBy(() => mode("read_only"), () => mode("full"))).toBe("stopped");
  });

  it("sessão revogada no meio para a resposta", async () => {
    const cookie = team.member.cookie;
    const status = await cutBy(
      () => owner`delete from session where user_id = ${team.member.id}`,
      async () => {
        team.member.cookie = await signIn(team.member.email);
        await call("POST", "/api/tenant/active", {
          cookie: team.member.cookie,
          body: { tenantId: team.tenantId },
        });
      },
    );
    expect(status).toBe("stopped");
    expect(team.member.cookie).not.toBe(cookie);
  });

  it("removida da equipe no meio: a resposta para e a conversa some com ela", async () => {
    script([{ text: "parte", hang: true }]);
    const id = randomUUID();
    const reading = chunksOf(await send(team.member.cookie, id));
    const [row] = await owner<{ id: string }[]>`
      select id from member where user_id = ${team.member.id} and organization_id = ${team.tenantId}
    `;
    const removed = await call("DELETE", `/api/team/members/${row?.id}`, { cookie: team.owner.cookie });
    expect(removed.status).toBe(200);
    await reading;

    const left = await asPlatform(owner, (tx) => tx`select id from ai_thread where id = ${id}`);
    expect(left).toHaveLength(0);
    await addMember(owner, team.tenantId, team.member, "member");
  });
});

describe("limites da rota", () => {
  it("mensagens por minuto são da pessoa, com o código próprio, e a falha do provedor também conta", async () => {
    const restore = chatEnv({ AI_RATE_PER_MIN: 1 });
    try {
      // Pessoa nova: o contador do minuto é dela.
      const fresh = await chatTenant(owner, 10);
      script([{ throws: providerError(400) }, { text: "oi" }]);
      expect((await send(fresh.member.cookie, randomUUID())).status).toBeGreaterThanOrEqual(500);
      const refused = await send(fresh.member.cookie, randomUUID());
      expect(refused.status).toBe(429);
      expect(await codeOf(refused)).toBe("AI_RATE_LIMITED");
      expect((await send(fresh.owner.cookie, randomUUID())).status).toBe(200);
      await removeTenantRow(fresh.tenantId);
    } finally {
      restore();
    }
  });

  it("texto acima do teto de caracteres é 400", async () => {
    const restore = chatEnv({ AI_MAX_INPUT_CHARS: 10 });
    script([]);
    const response = await send(team.member.cookie, randomUUID(), "x".repeat(11));
    restore();
    expect(response.status).toBe(400);
  });

  it("agente: sem o módulo dele, o pedido é recusado; em conversa que existe, é 400", async () => {
    script([{ text: "oi" }]);
    const agentId = randomUUID();
    const refused = await send(team.member.cookie, randomUUID(), "oi", { agentId });
    expect(refused.status).toBe(409);
    expect(await codeOf(refused)).toBe("AI_AGENT_UNAVAILABLE");

    const id = randomUUID();
    await chunksOf(await send(team.member.cookie, id));
    await settledThread(team.member.cookie, id);
    expect((await send(team.member.cookie, id, "oi", { agentId })).status).toBe(400);

    // Conversa com agente gravado e sem o módulo: abre, só para leitura.
    await setThread(id, { agent_id: agentId });
    expect((await threadOf(team.member.cookie, id)).thread.writable).toBe(false);
    expect(await codeOf(await send(team.member.cookie, id))).toBe("AI_AGENT_UNAVAILABLE");
  });

  it("modelo sem preço ou de provedor sem chave não é oferecido nem aceito", async () => {
    script([{ text: "oi" }]);
    const unpriced = await insertModel({ label: "Sem preço", inputUsdPerMtok: null });
    const id = randomUUID();
    await chunksOf(await send(team.member.cookie, id));
    await settledThread(team.member.cookie, id);

    const offered = async () => {
      const response = await call("GET", "/api/ai/config", { cookie: team.member.cookie });
      return ((await response.json()) as AiChatConfig).models.map((model) => model.id);
    };
    expect(await offered()).not.toContain(unpriced.id);
    expect((await offered()).length).toBeGreaterThan(0);
    const chosen = await call("PATCH", `/api/ai/threads/${id}`, {
      cookie: team.member.cookie,
      body: { modelId: unpriced.id },
    });
    expect(await codeOf(chosen)).toBe("AI_MODEL_UNAVAILABLE");

    const restore = overrideEnv({ AI_OPENROUTER_API_KEY: undefined });
    try {
      expect(await offered()).toEqual([]);
    } finally {
      restore();
    }
  });

  it("modelo escolhido na conversa é o que roda, só se a organização permite", async () => {
    const other = await insertModel({ label: "Outro modelo" });
    const provider = script([{ text: "oi" }, { text: "oi" }]);
    const id = randomUUID();
    await chunksOf(await send(team.member.cookie, id));
    await settledThread(team.member.cookie, id);

    const choose = () =>
      call("PATCH", `/api/ai/threads/${id}`, {
        cookie: team.member.cookie,
        body: { modelId: other.id },
      });
    expect((await choose()).status).toBe(200);
    await chunksOf(await send(team.member.cookie, id, "e agora"));
    expect(provider.calls[1]?.modelId).toBe(other.modelId);
    await settledThread(team.member.cookie, id);

    const put = (modelChoiceEnabled: boolean) =>
      call("PUT", "/api/ai/settings", { cookie: team.owner.cookie, body: { modelChoiceEnabled } });
    expect((await put(false)).status).toBe(200);
    expect(await codeOf(await choose())).toBe("AI_MODEL_CHOICE_DISABLED");
    expect((await put(true)).status).toBe(200);
  });
});
