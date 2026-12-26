import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { createCsrfGuard } from "@/api/security";
import { currentPrincipal, runAs } from "@/lib/auth/principal";
import { createDispatcher } from "@/lib/tools/dispatcher";
import { defineTool } from "@/lib/tools/define-tool";
import { ok } from "@/lib/tools/outcome";
import { testPrincipal } from "@/lib/tools/testing";
import type { DeclaredRoute, Outcome } from "@/lib/tools/types";

/** Como a ferramenta chega à API: só a rota declarada, só o principal, e nada do que falhou por dentro. */

const ID = "44444444-4444-4444-8444-444444444444";

const tool = defineTool({
  name: "mexer_em_coisas",
  set: "organizacao",
  category: "write",
  permission: null,
  title: "Mexer em coisas",
  description: "Ferramenta de teste do despachante, com rotas de todo tipo.",
  input: {},
  routes: {
    lista: { method: "GET", path: "/api/coisas" },
    uma: { method: "GET", path: "/api/coisas/:id", params: { id: "uuid" } },
    numero: { method: "GET", path: "/api/coisas/numero/:n", params: { n: "int" } },
    criar: { method: "POST", path: "/api/coisas" },
  },
  execute: async () => ok({}),
});

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function setup(respond: (request: Request) => Response | Promise<Response>, timeoutMs?: number) {
  const requests: Request[] = [];
  const beforeWrite = vi.fn();
  const onWritten = vi.fn();
  const principal = testPrincipal();
  const call = createDispatcher({
    tool,
    principal,
    beforeWrite,
    onWritten,
    timeoutMs,
    origin: "http://localhost:5173",
    fetch: (request) => {
      requests.push(request);
      return respond(request);
    },
  });
  return { call, requests, beforeWrite, onWritten, principal };
}

const failureOf = (result: { ok: boolean; failure?: Outcome }) => {
  if (result.ok || !result.failure || result.failure.kind === "ok") throw new Error("esperava falha");
  return result.failure;
};

describe("pedido", () => {
  it("monta caminho, consulta e corpo, sem nenhum cabeçalho de fora", async () => {
    const { call, requests } = setup(() => json({ feito: true }));
    await call("uma", { params: { id: ID }, query: { q: "a&b=c", vazio: undefined, n: 2, sim: true } });
    await call("criar", { body: { nome: "João" } });

    const [read, write] = requests;
    expect(read?.url).toBe(`http://localhost:5173/api/coisas/${ID}?q=a%26b%3Dc&n=2&sim=true`);
    expect([...(read?.headers.keys() ?? [])]).toEqual(["accept"]);
    expect([...(write?.headers.keys() ?? [])].sort()).toEqual(["accept", "content-type"]);
    expect(await write?.json()).toEqual({ nome: "João" });
  });

  it("escrita sem corpo leva o tipo JSON: sem ele o csrfGuard a toma por formulário", async () => {
    const { call, requests } = setup(() => json({}));
    await call("criar");
    expect(requests[0]?.headers.get("content-type")).toBe("application/json");
    const guard = new Hono();
    guard.use(createCsrfGuard(() => "http://localhost:5173"));
    guard.post("*", (c) => c.json({}));
    expect((await guard.request(requests[0] as Request)).status).toBe(200);
  });

  it("roda como o principal, e só durante a chamada", async () => {
    const seen: unknown[] = [];
    const { call, principal } = setup(async () => {
      await Promise.resolve();
      seen.push(currentPrincipal());
      return json({});
    });
    await call("lista");
    expect(seen).toEqual([principal]);
    expect(currentPrincipal()).toBeUndefined();
  });

  it("duas chamadas ao mesmo tempo não trocam de principal", async () => {
    const seen: string[] = [];
    const respond = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      seen.push(currentPrincipal()?.budgetKey ?? "nenhum");
      return json({});
    };
    const a = setup(respond);
    const b = setup(respond);
    await Promise.all([a.call("lista"), b.call("lista")]);
    expect(seen.sort()).toEqual([a.principal.budgetKey, b.principal.budgetKey].sort());
  });

  it("dentro de outro principal, vale o da ferramenta", async () => {
    let seen: string | undefined;
    const { call, principal } = setup(() => {
      seen = currentPrincipal()?.budgetKey;
      return json({});
    });
    await runAs(testPrincipal(), () => call("lista"));
    expect(seen).toBe(principal.budgetKey);
  });
});

describe("rota", () => {
  it.each(["outra", "constructor", "__proto__", "/api/admin/users"])("não declarada: %s", async (name) => {
    const { call, requests } = setup(() => json({}));
    await expect(call(name)).rejects.toThrow(/não declarada/);
    expect(requests).toHaveLength(0);
  });

  it.each([
    "",
    "1",
    "../admin/users",
    "..%2Fadmin",
    `${ID}/..`,
    `${ID}?x=1`,
    `${ID}#x`,
    `${ID} `,
    ` ${ID}`,
    `${ID}\n`,
    `${ID}%00`,
    `${ID}\\`,
    ID.replace("4", "%34"),
  ])("id que não é uuid nunca sai: %j", async (id) => {
    const { call, requests } = setup(() => json({}));
    const failure = failureOf(await call("uma", { params: { id } }));
    expect(failure.code).toBe("nao_encontrado");
    expect(requests).toHaveLength(0);
  });

  it("sem o parâmetro, ou com um herdado, também não", async () => {
    const { call, requests } = setup(() => json({}));
    expect(failureOf(await call("uma")).code).toBe("nao_encontrado");
    expect(failureOf(await call("uma", { params: Object.create({ id: ID }) })).code).toBe("nao_encontrado");
    expect(requests).toHaveLength(0);
  });

  it.each([-1, 1.5, "1e3", "01", "0x1", Number.NaN])("int recusa %s", async (n) => {
    const { call, requests } = setup(() => json({}));
    expect(failureOf(await call("numero", { params: { n } })).code).toBe("nao_encontrado");
    expect(requests).toHaveLength(0);
  });

  it("a lista negra vence a declaração, mesmo em quem fura o defineTool", () => {
    const route = { method: "GET", path: "/api/admin/users" } as DeclaredRoute;
    expect(() =>
      defineTool({
        name: "ler_contas",
        set: "organizacao",
        category: "read",
        permission: null,
        title: "Ler contas",
        description: "Tenta ler as contas da plataforma por fora.",
        input: {},
        routes: { contas: route },
        execute: async () => ok({}),
      }),
    ).toThrow(/ler_contas/);
    // E o que já foi definido não muda depois.
    expect(() => {
      (tool.routes as Record<string, DeclaredRoute>).contas = route;
    }).toThrow();
    expect(() => {
      (tool.routes.lista as { path: string }).path = "/api/admin/users";
    }).toThrow();
  });
});

describe("resposta", () => {
  it("2xx em JSON volta; 204 volta nulo", async () => {
    expect(await setup(() => json({ a: 1 }, 201)).call("lista")).toEqual({
      ok: true,
      status: 201,
      data: { a: 1 },
    });
    expect(await setup(() => new Response(null, { status: 204 })).call("lista")).toMatchObject({
      ok: true,
      data: null,
    });
  });

  it("2xx que não é JSON, ou maior que 2 MB, não volta", async () => {
    const html = setup(() => new Response("<html>", { headers: { "content-type": "text/html" } }));
    expect(failureOf(await html.call("lista")).code).toBe("resposta_grande_demais");

    const big = setup(() => json({ a: "x".repeat(2 * 1024 * 1024) }));
    expect(failureOf(await big.call("lista")).code).toBe("resposta_grande_demais");
  });

  it.each([
    [400, { error: "Informe o nome." }, "entrada_invalida", "error"],
    [422, {}, "entrada_invalida", "error"],
    [401, { error: "Não autenticado." }, "conta_pendente", "refused"],
    [403, { code: "EMAIL_NOT_VERIFIED" }, "conta_pendente", "refused"],
    [403, { code: "PHONE_UNVERIFIED" }, "conta_pendente", "refused"],
    [403, { code: "PERMISSION_DENIED" }, "sem_permissao", "refused"],
    [403, { code: "ASSISTANT_NOT_ALLOWED" }, "sem_permissao", "refused"],
    [403, { code: "TENANT_SUSPENDED" }, "organizacao_bloqueada", "refused"],
    [403, { code: "TENANT_READ_ONLY" }, "organizacao_bloqueada", "refused"],
    [403, { code: "TENANT_2FA_REQUIRED" }, "organizacao_bloqueada", "refused"],
    [403, { code: "PLAN_LIMIT_REACHED" }, "limite_do_plano", "refused"],
    [404, { code: "NOT_FOUND" }, "nao_encontrado", "error"],
    [409, { code: "PHONE_IN_USE" }, "phone_in_use", "error"],
    [409, { code: "constructor" }, "conflito", "error"],
    [409, {}, "conflito", "error"],
    [429, {}, "limite_de_chamadas", "refused"],
    [500, { error: "x" }, "erro_interno", "error"],
    [503, { code: "TENANT_READ_ONLY" }, "erro_interno", "error"],
    [302, {}, "erro_interno", "error"],
  ])("%i %j vira %s", async (status, body, code, kind) => {
    const failure = failureOf(await setup(() => json(body, status)).call("lista"));
    expect(failure).toMatchObject({ code, kind, content: { mensagem: expect.any(String), dica: expect.any(String) } });
  });

  it("do corpo do erro só passam code e error, e de 5xx não passa nada", async () => {
    const body = { error: "Já existe.", code: "PHONE_IN_USE", name: "Maria", customerId: ID, stack: "at x" };
    const conflict = JSON.stringify(failureOf(await setup(() => json(body, 409)).call("lista")));
    expect(conflict).toContain("Já existe.");
    expect(conflict).not.toMatch(/Maria|stack|44444444/);

    const internal = JSON.stringify(failureOf(await setup(() => json(body, 500)).call("lista")));
    expect(internal).not.toMatch(/Já existe|Maria|PHONE/i);
  });
});

describe("tempo e escrita", () => {
  it("passa do prazo: tempo_esgotado, e a escrita conta como feita", async () => {
    const never = () => new Promise<Response>(() => {});
    const { call, onWritten } = setup(never, 10);
    expect(failureOf(await call("lista")).code).toBe("tempo_esgotado");
    expect(onWritten).not.toHaveBeenCalled();
    expect(failureOf(await call("criar", { body: {} })).code).toBe("tempo_esgotado");
    expect(onWritten).toHaveBeenCalled();
  });

  it("o portão é conferido antes de o pedido sair, e só na escrita", async () => {
    const { call, requests, beforeWrite, onWritten } = setup(() => json({}));
    await call("lista");
    expect(beforeWrite).not.toHaveBeenCalled();

    beforeWrite.mockImplementation(() => {
      throw new Error("fechado");
    });
    await expect(call("criar", { body: {} })).rejects.toThrow("fechado");
    expect(requests).toHaveLength(1);
    expect(onWritten).not.toHaveBeenCalled();
  });

  it("2xx com corpo ilegível: a escrita conta, e o erro não leva trecho da resposta", async () => {
    const broken = () =>
      new Response('{"nome":Maria 11999990000}', { headers: { "content-type": "application/json" } });
    const { call, onWritten } = setup(broken);
    const error = await call("criar", { body: {} }).catch((reason: unknown) => reason);
    expect(onWritten).toHaveBeenCalledTimes(1);
    expect(error).toBeInstanceOf(Error);
    expect(`${(error as Error).stack} ${String((error as Error).cause)}`).not.toMatch(/Maria|11999/);
  });

  it("escrita recusada pela rota não conta como feita", async () => {
    const { call, onWritten } = setup(() => json({}, 409));
    await call("criar", { body: {} });
    expect(onWritten).not.toHaveBeenCalled();
  });

  it("escrita que falhou por dentro pode ter gravado: conta como feita", async () => {
    const { call, onWritten } = setup(() => json({}, 500));
    await call("criar", { body: {} });
    expect(onWritten).toHaveBeenCalledTimes(1);
  });
});
