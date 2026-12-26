import { describe, expect, it, vi } from "vitest";
import type { ToolPrincipal } from "@/lib/auth/principal";
import { type AsPerson, decideApproval, describeApproval } from "@/lib/tools/approval";
import { TOOLS } from "@/lib/tools/catalog";
import { type FakeAnswer, memoryApprovals, runForTest, testPrincipal } from "@/lib/tools/testing";
import type { DefinedTool } from "@/lib/tools/types";

/** A regra do pedido de exclusão, sem banco. O `WHERE` de verdade é provado em `tests/db/approval.test.ts`. */

vi.mock("@/lib/env", () => ({
  getEnv: () => ({ TOOL_APPROVAL_TTL_MIN: 15, APP_URL: "http://localhost:42080" }),
}));
const audits = vi.hoisted(() => [] as { action: string; entry: Record<string, unknown> }[]);
vi.mock("@/lib/audit", async (original) => ({
  ...(await original<typeof import("@/lib/audit")>()),
  audit: async (action: string, entry: Record<string, unknown>) => void audits.push({ action, entry }),
}));

const ID = "44444444-4444-4444-8444-444444444444";
const OTHER = "55555555-5555-4555-8555-555555555555";
const toolNamed = (name: string) => TOOLS.find((tool) => tool.name === name) as DefinedTool;
const TAG = toolNamed("excluir_etiqueta");

const tag = (changes: object = {}) => ({ id: ID, name: "VIP", color: "#fff", usage: 3, ...changes });
const tags = (...list: object[]) => ({ "GET /api/tags": { body: { tags: list } } });

const CASES = [
  {
    name: "excluir_cliente",
    args: { cliente_id: ID },
    read: `GET /api/customers/${ID}`,
    body: { customer: { id: ID, name: "Ana", updatedAt: "2026-01-01", conversationCount: 2, createdAt: "2025-03-10T15:00:00Z", phone: "+5511999990000", phoneNormalized: "5511999990000", email: "ana@x.com" } },
    title: 'Excluir o cliente "Ana"',
    impact: /2 conversas de WhatsApp/,
    remove: { path: `/api/customers/${ID}`, body: "" },
  },
  {
    name: "excluir_etiqueta",
    args: { etiqueta_id: ID },
    read: "GET /api/tags",
    body: { tags: [tag({ id: OTHER, name: "Outra" }), tag()] },
    title: 'Excluir a etiqueta "VIP"',
    impact: /3 clientes/,
    remove: { path: `/api/tags/${ID}`, body: "" },
  },
  {
    name: "excluir_campo_adicional",
    args: { campo_id: ID },
    read: "GET /api/custom-fields",
    body: { fields: [{ id: ID, key: "convenio", label: "Convênio", type: "text", archived: false, usage: 1 }] },
    title: 'Excluir o campo adicional "Convênio"',
    impact: /apagado de 1 cliente\./,
    remove: { path: `/api/custom-fields/${ID}`, body: '{"confirm":"convenio"}' },
  },
];

/** A API como a pessoa a chama: `reads` responde aos `GET`, `remove` ao `DELETE`. */
function person(reads: unknown, remove: { status?: number; body?: unknown } | (() => never) = {}) {
  const calls: { method: string; path: string; body: string }[] = [];
  const send: AsPerson = async (request) => {
    const { pathname } = new URL(request.url);
    calls.push({ method: request.method, path: pathname, body: await request.text() });
    if (request.method === "GET") {
      return reads === null ? Response.json({ error: "Não encontrado." }, { status: 404 }) : Response.json(reads);
    }
    const { status = 200, body = { ok: true } } = typeof remove === "function" ? remove() : remove;
    return Response.json(body, { status });
  };
  return { send, calls, deletes: () => calls.filter(({ method }) => method === "DELETE") };
}

const ownerOf = ({ tenantId, via, viaId, userId }: ToolPrincipal) => ({
  tenantId: tenantId as string,
  via,
  viaId,
  userId: userId as string,
});

/** Uma conexão que pede, sempre a mesma. */
function connection(tool = TAG) {
  const approvals = memoryApprovals();
  const principal = testPrincipal();
  const access = { permissions: [...tool.permissions] };
  return {
    approvals,
    principal,
    ask: (answers: Record<string, FakeAnswer>, id = ID) =>
      runForTest(tool, { etiqueta_id: id }, { answers, principal, access, approvals }),
    decide: (send: AsPerson, decision: "approve" | "refuse" = "approve", changes: object = {}) =>
      decideApproval(
        { ...ownerOf(principal), approvalId: approvals.rows.at(-1)?.id as string, decision, tool, send, ...changes },
        approvals.store,
      ),
  };
}
const codeOf = (outcome: { kind: string; code?: string }) => outcome.code ?? outcome.kind;

describe("o pedido", () => {
  it.each(CASES)("$name: só lê, guarda só ids e devolve o resumo com onde aprovar", async ({ name, args, read, body, title, impact }) => {
    const tool = toolNamed(name);
    const { outcome, calls, approvals } = await runForTest(tool, args, {
      answers: { [read]: { body } },
      access: { permissions: [...tool.permissions] },
    });

    expect(calls.map(({ method }) => method)).toEqual(["GET"]);
    expect(Object.values(tool.routes).every(({ method }) => method === "GET")).toBe(true);
    expect(outcome).toMatchObject({
      kind: "refused",
      code: "aprovacao_pendente",
      content: { resumo: { titulo: title }, onde_aprovar: expect.stringContaining("Assistentes → Aprovações") },
    });
    const text = JSON.stringify(outcome);
    expect(text).toMatch(impact);
    expect(text).not.toMatch(/99999|ana@x/);

    // Nada na resposta serve para aprovar, e o registro não guarda nome nem impacto.
    const [row] = approvals.rows;
    expect(row).toMatchObject({ status: "pending", targetId: ID, tool: name });
    expect(text).not.toContain(row?.id);
    expect(text).not.toContain(row?.stateHash);
    expect(JSON.stringify(row)).not.toMatch(/VIP|Ana|Conv/);
  });

  it("chamar de novo reencontra o mesmo pedido", async () => {
    const mine = connection();
    await mine.ask(tags(tag()));
    expect(codeOf((await mine.ask(tags(tag({ color: "#000" })))).outcome)).toBe("aprovacao_pendente");
    expect(mine.approvals.rows).toHaveLength(1);
  });

  it("mudou enquanto esperava: o pedido novo toma o lugar do velho", async () => {
    const mine = connection();
    await mine.ask(tags(tag()));
    expect(codeOf((await mine.ask(tags(tag({ name: "VIP 2" })))).outcome)).toBe("aprovacao_pendente");
    expect(mine.approvals.rows.map(({ status }) => status)).toEqual(["expired", "pending"]);
  });

  it("alvo que não existe ou id malformado não vira pedido", async () => {
    const mine = connection();
    expect(codeOf((await mine.ask(tags())).outcome)).toBe("nao_encontrado");
    expect(codeOf((await mine.ask({}, "z".repeat(36))).outcome)).toBe("nao_encontrado");
    expect(mine.approvals.rows).toEqual([]);
  });

  it("até 5 esperando por conexão", async () => {
    const mine = connection();
    const ids = Array.from({ length: 6 }, () => crypto.randomUUID());
    const codes = [];
    for (const id of ids) codes.push(codeOf((await mine.ask(tags(tag({ id })), id)).outcome));
    expect(codes).toEqual([...Array(5).fill("aprovacao_pendente"), "pedidos_demais"]);
  });

  it.each(["assistant", "agent"] as const)("%s: ainda não pede exclusão, e nada nasce", async (via) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { outcome, approvals, calls } = await runForTest(TAG, { etiqueta_id: ID }, {
      answers: tags(tag()),
      principal: { via },
      access: { permissions: [...TAG.permissions] },
    });
    expect(codeOf(outcome)).toBe("erro_interno");
    expect(approvals.rows).toEqual([]);
    expect(calls).toEqual([]);
  });
});

const ownerQuery = (row?: { tenantId: string; via: ToolPrincipal["via"]; userId: string }) => {
  if (!row) throw new Error("nenhum pedido");
  return { tenantId: row.tenantId, via: row.via, userId: row.userId };
};

describe("a tela", () => {
  it("cliente: a pessoa vê telefone e data de cadastro, que o assistente não muda nem recebe", async () => {
    const [{ args, read, body }] = CASES as [(typeof CASES)[0]];
    const tool = toolNamed("excluir_cliente");
    const { outcome, approvals } = await runForTest(tool, args, {
      answers: { [read]: { body } },
      access: { permissions: [...tool.permissions] },
    });
    const [approval] = await approvals.store.pending(ownerQuery(approvals.rows[0]));
    const now = await describeApproval(tool, approval as never, person(body).send);
    expect(now).toMatchObject({ kind: "ready", details: ["Telefone: +55 (11) 99999-0000", "Cadastrado em 10/03/2025"] });
    expect(JSON.stringify(outcome)).not.toMatch(/99999|10\/03\/2025|Telefone/);
  });

  it("nome com caractere invisível sai limpo", async () => {
    const mine = connection();
    const name = "VIP\u202Epiv";
    await mine.ask(tags(tag({ name })));
    const [approval] = await mine.approvals.store.pending(ownerQuery(mine.approvals.rows[0]));
    const now = await describeApproval(TAG, approval as never, person({ tags: [tag({ name })] }).send);
    expect(now).toMatchObject({ kind: "ready", label: "VIPpiv" });
  });
});

describe("a decisão", () => {
  it.each(CASES)("$name: excluir roda a rota de sempre, uma vez, e fecha o pedido", async ({ name, args, read, body, remove }) => {
    audits.length = 0;
    const tool = toolNamed(name);
    const principal = testPrincipal();
    const { approvals } = await runForTest(tool, args, {
      answers: { [read]: { body } },
      principal,
      access: { permissions: [...tool.permissions] },
    });
    const [row] = approvals.rows;
    const { send, deletes } = person(body);
    const click = () =>
      decideApproval({ ...ownerOf(principal), approvalId: row?.id as string, decision: "approve", tool, send }, approvals.store);

    expect(await click()).toEqual({ kind: "executed" });
    expect(deletes()).toEqual([{ method: "DELETE", ...remove }]);
    expect(row).toMatchObject({ status: "executed", outcomeCode: null });
    expect(await click()).toEqual({ kind: "unavailable" });
    expect(deletes()).toHaveLength(1);
    expect(audits).toEqual([
      {
        action: "tool.approval_decided",
        entry: expect.objectContaining({
          actor: { id: principal.userId },
          origin: { via: "mcp", viaId: principal.viaId },
          metadata: { tool: name, approvalId: row?.id, decision: "approved" },
        }),
      },
    ]);
  });

  it("dois cliques juntos: uma exclusão", async () => {
    const mine = connection();
    await mine.ask(tags(tag()));
    const { send, deletes } = person({ tags: [tag()] });
    const kinds = (await Promise.all([mine.decide(send), mine.decide(send)])).map(({ kind }) => kind);
    expect(kinds.sort()).toEqual(["executed", "unavailable"]);
    expect(deletes()).toHaveLength(1);
  });

  it.each([
    ["outra pessoa", { userId: OTHER }],
    ["outra organização", { tenantId: OTHER }],
    ["outra conexão", { viaId: OTHER }],
    ["outra origem", { via: "assistant" }],
    ["outra ferramenta", { tool: toolNamed("excluir_cliente") }],
    ["outro pedido", { approvalId: OTHER }],
  ])("%s não decide, nem para recusar", async (_name, changes) => {
    const mine = connection();
    await mine.ask(tags(tag()));
    const { send, calls } = person({ tags: [tag()] });
    expect(await mine.decide(send, "approve", changes)).toEqual({ kind: "unavailable" });
    expect(await mine.decide(send, "refuse", changes)).toEqual({ kind: "unavailable" });
    expect(calls).toEqual([]);
    expect(mine.approvals.rows[0]?.status).toBe("pending");
  });

  it("em nome de um assistente, lança antes de olhar o pedido", async () => {
    const mine = connection();
    await mine.ask(tags(tag()));
    const { send, calls } = person({ tags: [tag()] });
    // Uma ferramenta que tentasse aprovar por dentro da chamada dela.
    const errors: unknown[] = [];
    await runForTest(TAG, { etiqueta_id: OTHER }, {
      access: { permissions: [...TAG.permissions] },
      answers: {
        "GET /api/tags": async () => {
          await mine.decide(send).catch((error) => errors.push(error));
          await describeApproval(TAG, (await mine.approvals.store.pending(ownerOf(mine.principal)))[0] as never, send).catch(
            (error) => errors.push(error),
          );
          return { body: { tags: [] } };
        },
      },
    });
    expect(errors).toEqual([expect.objectContaining({ message: expect.stringMatching(/só da pessoa/) }), expect.any(Error)]);
    expect(calls).toEqual([]);
    expect(mine.approvals.rows[0]?.status).toBe("pending");
  });

  it.each([
    ["mudou", { tags: [tag({ usage: 4 })] }],
    ["sumiu da lista", { tags: [] }],
    ["não existe mais", null],
  ])("o registro %s: nada é excluído, e dá para pedir de novo na hora", async (_name, reads) => {
    const mine = connection();
    await mine.ask(tags(tag()));
    const { send, deletes } = person(reads);
    expect(await mine.decide(send)).toEqual({ kind: "changed" });
    expect(deletes()).toEqual([]);
    expect(mine.approvals.rows[0]).toMatchObject({ status: "expired", outcomeCode: "estado_mudou" });
    expect(codeOf((await mine.ask(tags(tag({ usage: 4 })))).outcome)).toBe("aprovacao_pendente");
  });

  it("a leitura recusada não consome o pedido", async () => {
    const mine = connection();
    await mine.ask(tags(tag()));
    const send: AsPerson = async () => Response.json({ error: "Sem permissão." }, { status: 403 });
    expect(await mine.decide(send)).toEqual({ kind: "failed", status: 403, data: { error: "Sem permissão." } });
    expect(mine.approvals.rows[0]?.status).toBe("pending");
  });
});

describe("o que o assistente recebe depois", () => {
  it("excluído: ok, sem pedir de novo", async () => {
    const mine = connection();
    await mine.ask(tags(tag()));
    await mine.decide(person({ tags: [tag()] }).send);
    expect((await mine.ask(tags())).outcome).toMatchObject({ kind: "ok", data: { id: ID, excluido: true } });
    expect(mine.approvals.rows).toHaveLength(1);
  });

  it("recusado: só depois de 10 minutos", async () => {
    const mine = connection();
    await mine.ask(tags(tag()));
    expect(await mine.decide(person(null).send, "refuse")).toEqual({ kind: "refused" });
    expect(codeOf((await mine.ask(tags(tag()))).outcome)).toBe("aprovacao_recusada");
    // Mudar o registro não encurta a espera.
    expect(codeOf((await mine.ask(tags(tag({ name: "Outro" })))).outcome)).toBe("aprovacao_recusada");
    const [row] = mine.approvals.rows;
    if (row) row.decidedAt = new Date(Date.now() - 11 * 60_000);
    expect(codeOf((await mine.ask(tags(tag()))).outcome)).toBe("aprovacao_pendente");
  });

  it("vencido: não dá para aprovar, e novo só depois de 10 minutos", async () => {
    const mine = connection();
    await mine.ask(tags(tag()));
    const [row] = mine.approvals.rows;
    if (row) row.expiresAt = new Date(Date.now() - 1000);
    const { send, calls } = person({ tags: [tag()] });
    expect(await mine.decide(send)).toEqual({ kind: "unavailable" });
    expect(calls).toEqual([]);
    expect(codeOf((await mine.ask(tags(tag()))).outcome)).toBe("aprovacao_recusada");
    if (row) row.expiresAt = new Date(Date.now() - 11 * 60_000);
    expect(codeOf((await mine.ask(tags(tag()))).outcome)).toBe("aprovacao_pendente");
  });

  it("a rota recusou: erro com o código, e a pessoa recebe a resposta dela", async () => {
    const mine = connection();
    await mine.ask(tags(tag()));
    const body = { error: "Somente leitura.", code: "TENANT_READ_ONLY" };
    const { send } = person({ tags: [tag()] }, { status: 403, body });
    expect(await mine.decide(send)).toEqual({ kind: "failed", status: 403, data: body });
    expect((await mine.ask(tags(tag()))).outcome).toMatchObject({
      kind: "error",
      code: "exclusao_falhou",
      content: { falha: "organizacao_bloqueada" },
    });
  });

  it.each([
    ["o servidor falhou", { status: 500 }],
    [
      "a chamada quebrou",
      () => {
        throw new Error("caiu");
      },
    ],
  ])("%s: desfecho desconhecido, e ninguém repete", async (_name, remove) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const mine = connection();
    await mine.ask(tags(tag()));
    const { send, deletes } = person({ tags: [tag()] }, remove as never);
    expect(await mine.decide(send)).toEqual({ kind: "unknown" });
    expect(mine.approvals.rows[0]?.status).toBe("executing");
    for (const list of [tags(tag()), tags()]) {
      expect(codeOf((await mine.ask(list)).outcome)).toBe("exclusao_sem_desfecho");
    }
    expect(await mine.decide(send)).toEqual({ kind: "unavailable" });
    expect(deletes()).toHaveLength(1);
  });
});
