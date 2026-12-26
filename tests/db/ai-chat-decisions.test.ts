import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type ToolPrincipal, runAs } from "@/lib/auth/principal";
import type { FakeTurn } from "@/lib/ai/testing";
import type { AiThreadDetail } from "@/lib/schemas/ai-chat";
import {
  type ChatTenant,
  chatEnv,
  chatTenant,
  chunksOf,
  codeOf,
  continueTurn,
  defaultTestModel,
  endChat,
  PASSWORD,
  script,
  send,
  settledThread,
  settingsOf,
  threadOf,
} from "./ai-chat-helpers";
import { currentDefaultModel, removeTenants } from "./ai-helpers";
import { asPlatform } from "./billing-helpers";
import { seedCloudChannel, tenantScope } from "./channels-helpers";
import { uniquePhone } from "./phone-helpers";
import { call, connectOwner } from "./tenant-helpers";
import { type WriteTarget, WRITE_ARGS, writeTarget } from "./tool-write-helpers";

/**
 * A escrita no chat: nada sai sem o clique da dona da conversa, e o clique só faz o que está gravado. Tudo
 * pela API, como a tela.
 */

let owner: postgres.Sql;
let team: ChatTenant;
let previousDefault: string | null;
let channelId: string;
let target: WriteTarget;
let restoreEnv = () => {};

/** Os cliques deste arquivo passam do limite por minuto: cada teste começa com contadores novos. */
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

type Decision = { id: string; status: string; title: string; lines: string[]; code: string | null; record: { id: string } | null };
type Part = { type: string; output?: string; input?: Record<string, unknown>; decision?: Decision };

const setCeiling = (values: Record<string, unknown> = {}) => {
  const { sets = ["clientes", "atendimento"], personal = true, write = true } = values;
  return asPlatform(
    owner,
    (tx) => tx`update ai_tenant_setting set sets = ${tx.json(sets as string[])}, enabled = true,
      personal_data_enabled = ${personal as boolean}, write_enabled = ${write as boolean}
      where tenant_id = ${team.tenantId}`,
  );
};

beforeAll(async () => {
  owner = connectOwner();
  previousDefault = await currentDefaultModel();
  await endChat(null);
  await defaultTestModel({ capabilities: ["tools"] });
  restoreEnv = chatEnv();
  team = await chatTenant(owner);
  channelId = (await seedCloudChannel(tenantScope(team.tenantId))).id;
}, 60_000);

beforeEach(async () => {
  round.number += 1;
  await setCeiling();
  target = await writeTarget(tenantScope(team.tenantId), team.tenantId, channelId);
});

afterEach(async () => {
  vi.restoreAllMocks();
  await asPlatform(owner, (tx) => tx`delete from ai_thread where tenant_id = ${team.tenantId}`);
  await asPlatform(owner, (tx) => tx`delete from tool_confirmation where tenant_id = ${team.tenantId}`);
  await asPlatform(owner, (tx) => tx`delete from tool_call where tenant_id = ${team.tenantId}`);
});

afterAll(async () => {
  restoreEnv();
  await endChat(previousDefault);
  await removeTenants(owner, [team.tenantId]);
  await owner.end();
});

const partsOf = (thread: AiThreadDetail) => (thread.messages.at(-1)?.parts ?? []) as Part[];
const toolPart = (thread: AiThreadDetail) => partsOf(thread).filter(({ type }) => type.startsWith("tool-")).at(-1);
const outputOf = (part?: Part) =>
  JSON.parse(part?.output ?? "{}") as { codigo?: string; confirmacao_id?: string; resumo?: { linhas: string[] } };

const nameOf = async (id = target.customerId) => {
  const [row] = await asPlatform(owner, (tx) => tx`select name from customer where id = ${id}`);
  return row?.name as string;
};
const confirmations = () =>
  asPlatform(
    owner,
    (tx) => tx`select id, tool, status, outcome_code, via, via_id from tool_confirmation
      where tenant_id = ${team.tenantId} order by created_at`,
  );

const decide = (action: "confirm" | "refuse", threadId: string, id: string, cookie = team.owner.cookie) =>
  call("POST", `/api/ai/threads/${threadId}/confirmations/${id}/${action}`, { cookie });
const decisionIn = async (response: Response) => {
  expect(response.status, await response.clone().text()).toBe(200);
  return ((await response.json()) as { part: Part }).part.decision as Decision;
};

/** O modelo pede a escrita, e a conversa para no cartão. */
async function ask(
  name = "atualizar_cliente",
  args: Record<string, unknown> = { id: target.customerId, nome: "Nome novo" },
  then: FakeTurn[] = [{ text: "Feito." }],
) {
  const threadId = randomUUID();
  const provider = script([{ tools: [{ name, input: args }] }, ...then]);
  await chunksOf(await send(team.owner.cookie, threadId, "Mude o nome"));
  const thread = await settledThread(team.owner.cookie, threadId);
  const id = outputOf(toolPart(thread)).confirmacao_id as string;
  expect(id, JSON.stringify(partsOf(thread))).toBeTruthy();
  return { threadId, id, provider, thread };
}

describe("o pedido", () => {
  it("para a resposta no cartão, com o resumo e sem código; nada muda", async () => {
    const before = await nameOf();
    const { threadId, thread, provider } = await ask();

    expect(provider.calls).toHaveLength(1);
    const output = outputOf(toolPart(thread));
    expect(output).toMatchObject({ codigo: "confirmacao_pendente", resumo: { linhas: [expect.stringContaining("Nome novo")] } });
    expect(output).not.toHaveProperty("confirmacao");
    expect(await nameOf()).toBe(before);
    expect(await confirmations()).toMatchObject([{ status: "pending", via: "assistant", via_id: threadId }]);
  });

  it("dois pedidos no mesmo passo: um cartão só", async () => {
    const threadId = randomUUID();
    const input = (nome: string) => ({ name: "atualizar_cliente", input: { id: target.customerId, nome } });
    script([{ tools: [input("Um"), input("Dois")] }]);
    await chunksOf(await send(team.owner.cookie, threadId));
    const codes = partsOf(await settledThread(team.owner.cookie, threadId))
      .filter(({ type }) => type.startsWith("tool-"))
      .map((part) => outputOf(part).codigo);

    expect(codes.sort()).toEqual(["aguardando_decisao", "confirmacao_pendente"]);
    expect(await confirmations()).toHaveLength(1);
  });

  it("com a escrita desligada, a ferramenta nem é oferecida", async () => {
    await setCeiling({ write: false });
    const provider = script([{ text: "Só consulto." }]);
    await chunksOf(await send(team.owner.cookie, randomUUID()));
    const offered = (provider.calls[0]?.options.tools ?? []).map(({ name }) => name);

    expect(offered).toContain("buscar_clientes");
    expect(offered.filter((name) => name in WRITE_ARGS)).toEqual([]);
  });

  it.each(["criar_cliente", "salvar_contato_como_cliente", "assumir_conversa", "aplicar_etiqueta_no_cliente", "favoritar_mensagem"])(
    "%s, que no MCP grava direto, aqui também espera o clique",
    async (name) => {
      const args = WRITE_ARGS[name]?.(target, team.member.id) ?? {};
      const { threadId, id } = await ask(name, args);
      const writes = () =>
        asPlatform(owner, (tx) => tx`select code from tool_call where tenant_id = ${team.tenantId}
          and tool = ${name} and outcome = 'ok'`);

      expect(await writes()).toEqual([]);
      expect(await decisionIn(await decide("confirm", threadId, id))).toMatchObject({ status: "executed" });
      expect(await writes()).toHaveLength(1);
    },
  );
});

describe("confirmar", () => {
  it("grava, guarda o desfecho na mensagem, e a resposta segue nela sabendo o que houve", async () => {
    const { threadId, id, provider } = await ask();
    const decision = await decisionIn(await decide("confirm", threadId, id));

    expect(decision).toMatchObject({ status: "executed", code: null, record: { id: target.customerId } });
    expect(await nameOf()).toBe("Nome novo");
    expect(provider.calls).toHaveLength(1);

    const messages = (await threadOf(team.owner.cookie, threadId)).messages.length;
    await chunksOf(await continueTurn(team.owner.cookie, threadId));
    const thread = await settledThread(team.owner.cookie, threadId);
    expect(thread.messages).toHaveLength(messages);
    expect(partsOf(thread).at(-1)).toMatchObject({ type: "text", text: "Feito." });
    // O cartão decidido continua na mensagem depois da continuação.
    expect(toolPart(thread)?.decision).toMatchObject({ id, status: "executed" });
    expect(JSON.stringify(provider.calls[1]?.options.prompt)).not.toContain("confirmacao_pendente");

    // A continuação é uma por decisão.
    expect(await codeOf(await continueTurn(team.owner.cookie, threadId))).toBe("AI_NOTHING_TO_CONTINUE");
  });

  it("dois cliques, juntos ou depois: escreve uma vez, e o segundo não diz outra coisa", async () => {
    const { threadId, id } = await ask("criar_cliente", { nome: "Cliente único", telefone: uniquePhone() });
    const both = await Promise.all([decide("confirm", threadId, id), decide("confirm", threadId, id)]);
    for (const response of both) {
      if (response.status === 200) expect((await decisionIn(response)).status).toBe("executed");
      else expect(await codeOf(response)).toBe("AI_THREAD_BUSY");
    }
    expect(both.some(({ status }) => status === 200)).toBe(true);
    expect((await decisionIn(await decide("confirm", threadId, id))).status).toBe("executed");
    // Recusar o que já foi feito não desfaz nem muda o que está escrito.
    expect((await decisionIn(await decide("refuse", threadId, id))).status).toBe("executed");

    const [count] = await asPlatform(owner, (tx) => tx`select count(*)::int as total from customer
      where tenant_id = ${team.tenantId} and name = 'Cliente único'`);
    expect(count?.total).toBe(1);
  });

  it("vale o que está gravado: o corpo não troca os argumentos", async () => {
    const { threadId, id } = await ask();
    const response = await call("POST", `/api/ai/threads/${threadId}/confirmations/${id}/confirm`, {
      cookie: team.owner.cookie,
      body: { args: { nome: "INJETADO" }, input: { id: target.customerId, nome: "INJETADO" } },
    });
    expect((await decisionIn(response)).status).toBe("executed");
    expect(await nameOf()).toBe("Nome novo");
  });

  it("mensagem gravada adulterada: o hash não bate, e nada é escrito", async () => {
    const before = await nameOf();
    const { threadId, id } = await ask();
    await asPlatform(owner, (tx) => tx`update ai_message
      set parts = replace(parts::text, 'Nome novo', 'Outro nome')::jsonb where thread_id = ${threadId}`);
    expect(await decisionIn(await decide("confirm", threadId, id))).toMatchObject({
      status: "failed",
      code: "confirmacao_invalida",
    });
    expect(await nameOf()).toBe(before);
  });

  it("o registro mudou depois do cartão: não sobrescreve", async () => {
    const { threadId, id } = await ask();
    await asPlatform(owner, (tx) => tx`update customer set name = 'Mudou na tela' where id = ${target.customerId}`);
    expect(await decisionIn(await decide("confirm", threadId, id))).toMatchObject({
      status: "failed",
      code: "confirmacao_invalida",
    });
    expect(await nameOf()).toBe("Mudou na tela");
  });

  it("vencido: diz que venceu e não escreve", async () => {
    const before = await nameOf();
    const { threadId, id } = await ask();
    await asPlatform(owner, (tx) => tx`update tool_confirmation set expires_at = now() - interval '1 second' where id = ${id}`);
    expect((await decisionIn(await decide("confirm", threadId, id))).status).toBe("expired");
    expect(await nameOf()).toBe(before);
  });

  it.each<[string, Record<string, unknown>]>([
    ["a escrita", { write: false }],
    ["a área", { sets: ["atendimento"] }],
    ["os dados pessoais", { personal: false }],
  ])("o owner fechou %s depois do cartão: o clique não escreve", async (_name, ceiling) => {
    const before = await nameOf();
    const { threadId, id } = await ask();
    await setCeiling(ceiling);
    await decide("confirm", threadId, id);
    expect(await nameOf()).toBe(before);
    expect(await confirmations()).toMatchObject([{ status: "failed" }]);
  });

  it("chat desligado: o clique nem chega", async () => {
    const before = await nameOf();
    const { threadId, id } = await ask();
    await asPlatform(owner, (tx) => tx`update ai_tenant_setting set enabled = false where tenant_id = ${team.tenantId}`);
    expect(await codeOf(await decide("confirm", threadId, id))).toBe("AI_DISABLED");
    expect(await nameOf()).toBe(before);
    expect(await confirmations()).toMatchObject([{ status: "pending" }]);
  });

  it("a rota recusa depois do clique: falhou, nunca feito", async () => {
    const phone = uniquePhone();
    const { threadId, id } = await ask("criar_cliente", { nome: "Repetido", telefone: phone });
    const first = await call("POST", "/api/customers", { cookie: team.owner.cookie, body: { name: "Primeiro", phone } });
    expect(first.status).toBe(201);
    const decision = await decisionIn(await decide("confirm", threadId, id));
    expect(["failed", "unknown"]).toContain(decision.status);
    expect(decision.code).not.toBe("confirmacao_invalida");
  });

  it("o servidor caiu entre consumir e gravar: desconhecido, sem repetir", async () => {
    const before = await nameOf();
    const { threadId, id } = await ask();
    await asPlatform(owner, (tx) => tx`update tool_confirmation set status = 'executing' where id = ${id}`);
    expect((await decisionIn(await decide("confirm", threadId, id))).status).toBe("unknown");
    expect(await nameOf()).toBe(before);
  });
});

describe("o servidor caiu com o clique no meio", () => {
  const stuck = async (row: "executing" | "executed" | "pending" | "podada") => {
    const { threadId, id } = await ask();
    await asPlatform(owner, (tx) => tx`update ai_thread set active_turn_id = ${randomUUID()},
      active_turn_at = now() - interval '1 hour' where id = ${threadId}`);
    await asPlatform(owner, (tx) =>
      row === "podada"
        ? tx`delete from tool_confirmation where id = ${id}`
        : tx`update tool_confirmation set status = ${row} where id = ${id}`,
    );
    return toolPart(await threadOf(team.owner.cookie, threadId));
  };

  it.each([["executing", "unknown"], ["executed", "executed"], ["podada", "unknown"]] as const)(
    "registro %s: abrir a conversa já mostra %s, e não um pedido que vence como não feito",
    async (row, status) => expect((await stuck(row))?.decision).toMatchObject({ status }),
  );

  it("ninguém tinha clicado: o pedido segue de pé", async () => {
    const part = await stuck("pending");
    expect(part?.decision).toBeUndefined();
    expect(outputOf(part).codigo).toBe("confirmacao_pendente");
  });
});

it("só o clique que decidiu libera a continuação", async () => {
  const { threadId, id } = await ask();
  const continues = async () => ((await (await decide("confirm", threadId, id)).json()) as { continues: boolean }).continues;
  expect(await continues()).toBe(true);
  expect(await continues()).toBe(false);
});

describe("quem clica, e quando", () => {
  it("outra pessoa, outra conversa, id inventado e visitante: 404 ou 401, e o pedido segue", async () => {
    const { threadId, id } = await ask();
    const other = await ask("atualizar_cliente", { id: target.customerId, nome: "Outra conversa" });
    for (const action of ["confirm", "refuse"] as const) {
      expect((await decide(action, threadId, id, team.member.cookie)).status).toBe(404);
      expect((await decide(action, other.threadId, id)).status).toBe(404);
      expect((await decide(action, threadId, randomUUID())).status).toBe(404);
      expect((await decide(action, threadId, id, "")).status).toBe(401);
      expect((await call("GET", `/api/ai/threads/${threadId}/confirmations/${id}/${action}`, { cookie: team.owner.cookie })).status).toBe(404);
    }
    expect((await confirmations()).map(({ status }) => status)).toEqual(["pending", "pending"]);
  });

  it("assistente nenhum clica, nem em nome da própria pessoa", async () => {
    const { threadId, id } = await ask();
    for (const via of ["mcp", "assistant", "agent"] as const) {
      const principal: ToolPrincipal = {
        via, viaId: threadId, budgetKey: threadId, userId: team.owner.id, scope: "tenant", tenantId: team.tenantId,
      };
      for (const action of ["confirm", "refuse"] as const) {
        const path = `/api/ai/threads/${threadId}/confirmations/${id}/${action}`;
        const status = await runAs(principal, async () => (await call("POST", path, { cookie: team.owner.cookie })).status);
        expect([401, 403], `${via} ${action}`).toContain(status);
      }
    }
    expect(await confirmations()).toMatchObject([{ status: "pending" }]);
  });

  it("com turno em curso, os dois botões recusam; passado o turno, o clique vale", async () => {
    const { threadId, id } = await ask();
    const hold = (when: string) =>
      asPlatform(owner, (tx) => tx`update ai_thread set active_turn_id = ${randomUUID()},
        active_turn_at = now() - ${when}::interval where id = ${threadId}`);
    await hold("0 seconds");
    for (const action of ["confirm", "refuse"] as const) {
      expect(await codeOf(await decide(action, threadId, id))).toBe("AI_THREAD_BUSY");
    }
    expect(await confirmations()).toMatchObject([{ status: "pending" }]);

    await hold("1 hour");
    expect((await decisionIn(await decide("confirm", threadId, id))).status).toBe("executed");
  });
});

describe("não confirmar", () => {
  it("cancelar encerra, não chama o modelo e não abre continuação", async () => {
    const before = await nameOf();
    const { threadId, id, provider } = await ask();
    expect(await decisionIn(await decide("refuse", threadId, id))).toMatchObject({ status: "refused" });

    expect(await nameOf()).toBe(before);
    expect(provider.calls).toHaveLength(1);
    expect((await continueTurn(team.owner.cookie, threadId)).status).not.toBe(200);
    expect((await decisionIn(await decide("confirm", threadId, id))).status).toBe("refused");
    expect(await nameOf()).toBe(before);
  });

  it("escrever outra coisa cancela o pedido, e o modelo fica sabendo", async () => {
    const before = await nameOf();
    const { threadId, id, provider } = await ask();
    await chunksOf(await send(team.owner.cookie, threadId, "sim, pode confirmar"));
    const thread = await settledThread(team.owner.cookie, threadId);

    expect(await nameOf()).toBe(before);
    expect(await confirmations()).toMatchObject([{ status: "refused" }]);
    const decided = thread.messages.flatMap(({ parts }) => parts as Part[]).find(({ decision }) => decision);
    expect(decided?.decision).toMatchObject({ id, status: "refused" });
    expect(JSON.stringify(provider.calls[1]?.options.prompt)).toContain("cancelado_pela_pessoa");
    // O pedido saiu da última mensagem: não há mais o que clicar.
    expect((await decide("confirm", threadId, id)).status).toBe(404);
  });

  it("com a organização em somente leitura, cancelar passa e confirmar não", async () => {
    const before = await nameOf();
    const { threadId, id } = await ask();
    const mode = (value: string) =>
      asPlatform(owner, (tx) => tx`update organization set access_mode = ${value} where id = ${team.tenantId}`);
    await mode("read_only");
    try {
      expect(await codeOf(await decide("confirm", threadId, id))).toBe("TENANT_READ_ONLY");
      expect(await nameOf()).toBe(before);
      expect((await decisionIn(await decide("refuse", threadId, id))).status).toBe("refused");
    } finally {
      await mode("full");
    }
  });
});

describe("o interruptor do owner", () => {
  it("ligar pede a senha; desligar, não; e a auditoria registra", async () => {
    await setCeiling({ write: false });
    const put = (body: object) => call("PUT", "/api/ai/settings", { cookie: team.owner.cookie, body });
    expect(await codeOf(await put({ writeEnabled: true }))).toBe("IDENTITY_REQUIRED");
    expect((await settingsOf(team.owner.cookie)).writeEnabled).toBe(false);
    expect((await put({ writeEnabled: true, identity: { password: PASSWORD } })).status).toBe(200);
    expect((await settingsOf(team.owner.cookie)).writeEnabled).toBe(true);
    expect((await put({ writeEnabled: false })).status).toBe(200);

    const [audit] = await asPlatform(owner, (tx) => tx`select metadata from audit_log
      where tenant_id = ${team.tenantId} and action = 'ai.setting_updated' order by created_at desc limit 1`);
    expect(audit?.metadata).toMatchObject({ changed: "writeEnabled", writeEnabled: false });
  });
});
