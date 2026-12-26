import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildCatalog, defineTool } from "@/lib/tools/define-tool";
import { confirmationField, idField } from "@/lib/tools/fields";
import { ok } from "@/lib/tools/outcome";
import type { DeclaredRoute, ToolInput, ToolRoutes, ToolSpec } from "@/lib/tools/types";

/** O que impede uma ferramenta errada de sequer carregar. */

type Loose = Partial<ToolSpec<ToolInput, ToolRoutes>>;

const read = (changes: Loose = {}) =>
  defineTool({
    name: "listar_coisas",
    set: "organizacao",
    category: "read",
    permission: null,
    title: "Listar coisas",
    description: "Lista as coisas da organização. Não altera nada.",
    input: {},
    routes: { coisas: { method: "GET", path: "/api/coisas" } },
    execute: async () => ok({}),
    ...changes,
  } as ToolSpec<ToolInput, ToolRoutes>);

const write = (changes: Loose = {}) =>
  read({
    name: "criar_coisa",
    category: "write",
    routes: { criar: { method: "POST", path: "/api/coisas" } },
    ...changes,
  });

const approving = (path: DeclaredRoute): NonNullable<Loose["approval"]> => ({
  action: "Excluir o cliente",
  route: path,
  target: { type: "customer", route: "ler", read: () => null },
});

const remove = (changes: Loose = {}) =>
  read({
    name: "excluir_cliente",
    set: "clientes",
    category: "delete",
    permission: "customer:delete",
    input: { cliente_id: idField("Id do cliente") },
    routes: { ler: { method: "GET", path: "/api/customers/:id", params: { id: "uuid" } } },
    approval: approving({ method: "DELETE", path: "/api/customers/:id", params: { id: "uuid" } }),
    ...changes,
  });

const route = (method: DeclaredRoute["method"], path: string): DeclaredRoute => ({
  method,
  path: path as DeclaredRoute["path"],
  params: Object.fromEntries(
    [...path.matchAll(/:(\w+)/g)].map((match) => [match[1] ?? "", "uuid" as const]),
  ),
});

describe("defineTool", () => {
  it("deriva o que os adaptadores leem", () => {
    const tool = read();
    expect(tool).toMatchObject({
      scope: "tenant",
      confirmation: "none",
      permissions: [],
      hourlyLimit: null,
      approval: null,
      annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
      jsonSchema: { type: "object", properties: {}, additionalProperties: false },
    });
    expect(tool.annotations.idempotentHint).toBeUndefined();

    expect(write().annotations).toEqual({
      readOnlyHint: false,
      destructiveHint: true,
      openWorldHint: false,
    });
    expect(write({ additive: true }).annotations.destructiveHint).toBe(false);
    expect(
      write({ routes: { por: { method: "PUT", path: "/api/coisas" } } }).annotations.idempotentHint,
    ).toBe(true);
    expect(remove()).toMatchObject({
      confirmation: "human",
      permissions: ["customer:delete"],
      annotations: { readOnlyHint: false, destructiveHint: true },
    });
  });

  it("o erro diz a ferramenta", () => {
    expect(() => read({ title: " " })).toThrow(/^Ferramenta listar_coisas: /);
  });

  it.each<[string, () => unknown]>([
    ["nome com maiúscula", () => read({ name: "Listar" })],
    ["nome curto", () => read({ name: "ab" })],
    ["nome com hífen", () => read({ name: "listar-coisas" })],
    ["nome longo", () => read({ name: `a${"b".repeat(64)}` })],
    ["conjunto desconhecido", () => read({ set: "outro" as never })],
    ["categoria desconhecida", () => read({ category: "outra" as never })],
    ["escopo desconhecido", () => read({ scope: "outro" as never })],
    ["descrição curta", () => read({ description: "Lista." })],
    ["descrição longa", () => read({ description: "a".repeat(351) })],
    ["permissão que não existe", () => read({ permission: "customer:fly" as never })],
    ["sem rota", () => read({ routes: {} })],
  ])("recusa %s", (_name, define) => {
    expect(define).toThrow(/^Ferramenta /);
  });

  it("consulta só tem GET, sem confirmação, aprovação nem teto por hora", () => {
    expect(() => read({ routes: { a: route("POST", "/api/coisas") } })).toThrow(/GET/);
    expect(() =>
      read({ confirmation: "token", input: { confirmacao: confirmationField() } }),
    ).toThrow();
    expect(() => read({ approval: remove().approval ?? undefined })).toThrow();
    expect(() => read({ hourlyLimit: 5 })).toThrow();
  });

  it("escrita sem rota de escrita não carrega", () => {
    expect(() => write({ routes: { a: route("GET", "/api/coisas") } })).toThrow();
    expect(() =>
      write({ category: "configure", routes: { a: route("GET", "/api/coisas") } }),
    ).toThrow();
  });

  it("a prévia do cartão só lê, e só existe na escrita que não pede código", () => {
    const describe = async () => ({ title: "Criar", lines: [] });
    const routes = { ler: { method: "GET", path: "/api/coisas" } } as const;
    expect(write({ preview: { routes, describe } }).preview).toBeTruthy();
    const posting = { ler: { method: "POST", path: "/api/coisas" } } as const;
    expect(() => write({ preview: { routes: posting, describe } })).toThrow("só declara rotas GET");
    expect(() => read({ preview: { routes, describe } })).toThrow("preview só em write");
  });

  it("só a consulta serve a terceiros", () => {
    expect(read({ external: true }).external).toBe(true);
    expect(() => write({ external: true })).toThrow();
  });

  it("teto por hora de 1 a 1000", () => {
    expect(write({ hourlyLimit: 20 }).hourlyLimit).toBe(20);
    for (const hourlyLimit of [0, 1001, 1.5]) expect(() => write({ hourlyLimit })).toThrow();
  });

  describe("confirmação", () => {
    it("código pede o campo, e o campo pede código", () => {
      const input = { confirmacao: confirmationField() };
      expect(write({ confirmation: "token", input }).confirmation).toBe("token");
      expect(() => write({ confirmation: "token" })).toThrow(/confirmacao/);
      expect(() => write({ input })).toThrow(/confirmacao/);
      expect(() =>
        write({
          confirmation: "token",
          input: { confirmacao: z.string().describe("código") },
        }),
      ).toThrow(/opcional/);
    });

    it("condicional só com código; aditiva só sem confirmação, e nunca em exclusão", () => {
      const input = { confirmacao: confirmationField() };
      expect(
        write({ confirmation: "token", conditionalConfirmation: true, input })
          .conditionalConfirmation,
      ).toBe(true);
      expect(() => write({ conditionalConfirmation: true })).toThrow();
      expect(() => write({ confirmation: "token", input, additive: true })).toThrow();
      expect(() => remove({ additive: true })).toThrow();
      expect(() => read({ additive: true })).toThrow();
    });
  });

  describe("exclusão", () => {
    it("exige aprovação da pessoa, e o modelo só lê o alvo", () => {
      expect(() => remove({ approval: undefined })).toThrow(/approval/);
      expect(() => remove({ confirmation: "token" })).toThrow();
      expect(() => remove({ confirmation: "none" })).toThrow();
      expect(() => remove({ routes: { a: route("PATCH", "/api/customers/:id") } })).toThrow();
      expect(() => remove({ routes: { a: route("DELETE", "/api/customers/:id") } })).toThrow();
    });

    it("a rota aprovada é DELETE e nominal", () => {
      expect(() => remove({ approval: approving(route("POST", "/api/customers/:id")) })).toThrow();
      expect(() => remove({ approval: approving(route("DELETE", "/api/channels/:id")) })).toThrow();
      expect(() => remove({ approval: approving(route("DELETE", "/api/tenant")) })).toThrow();
    });

    it("diz a ação e lê o alvo por uma rota declarada", () => {
      const valid = approving(route("DELETE", "/api/customers/:id"));
      expect(() => remove({ approval: valid })).not.toThrow();
      expect(() => remove({ approval: { ...valid, action: " " } })).toThrow(/ação/);
      expect(() => remove({ approval: { ...valid, target: { ...valid.target, route: "outra" } } })).toThrow(/routes/);
    });

    it("`human` e aprovação só existem nela", () => {
      expect(() => write({ confirmation: "human" })).toThrow();
      expect(() => write({ approval: remove().approval ?? undefined })).toThrow();
    });

    it("não tem campo de confirmação", () => {
      expect(() =>
        remove({ input: { cliente_id: idField("Id"), confirmacao: confirmationField() } }),
      ).toThrow(/confirmacao/);
    });

    it("nenhuma ferramenta alcança um DELETE, fora o vínculo nominal", () => {
      expect(() => write({ routes: { a: route("DELETE", "/api/coisas/:id") } })).toThrow(/DELETE/);
      expect(() =>
        write({ routes: { a: route("DELETE", "/api/customers/:id/tags/:tagId") } }),
      ).not.toThrow();
    });
  });

  describe("rotas", () => {
    it.each([
      "/coisas",
      "/api/",
      "/api/coisas/",
      "/api//coisas",
      "/api/../admin",
      "/api/coisas?x=1",
      "/api/coisas#x",
      "/api/%61dmin",
      "/api/Coisas",
      "/api/coisas/*",
      "https://fora.example/api/coisas",
    ])("recusa o caminho %s", (path) => {
      expect(() => read({ routes: { a: route("GET", path) } })).toThrow();
    });

    it("cada :param tem tipo, e só ele", () => {
      expect(() => read({ routes: { a: { method: "GET", path: "/api/coisas/:id" } } })).toThrow(/:id/);
      expect(() =>
        read({ routes: { a: { method: "GET", path: "/api/coisas", params: { id: "uuid" } } } }),
      ).toThrow();
      expect(() =>
        read({
          routes: { a: { method: "GET", path: "/api/coisas/:id", params: { id: "texto" as never } } },
        }),
      ).toThrow();
    });

    // Um exemplo de cada linha da lista negra da spec.
    it.each<[DeclaredRoute["method"], string]>([
      ["POST", "/api/inbox/conversations"],
      ["POST", "/api/inbox/conversations/:id/messages"],
      ["POST", "/api/inbox/messages/:id/retry"],
      ["POST", "/api/inbox/conversations/:id/transfer"],
      ["GET", "/api/inbox/conversations/:id/templates"],
      ["GET", "/api/inbox/media/:id"],
      ["GET", "/api/inbox/messages/:id/media"],
      ["GET", "/api/inbox/events"],
      ["POST", "/api/inbox/conversations/:id/agent/return"],
      ["POST", "/api/customers/:id/invite"],
      ["POST", "/api/customers/import"],
      ["GET", "/api/customers/imports/:id"],
      ["POST", "/api/customers/:id/phone-change"],
      ["PUT", "/api/customers/:id/team-link"],
      ["POST", "/api/team/invitations"],
      ["PATCH", "/api/team/members/:id"],
      ["POST", "/api/roles"],
      ["GET", "/api/invitations/:id"],
      ["POST", "/api/billing/checkout"],
      ["PATCH", "/api/tenant"],
      ["GET", "/api/tenant/security"],
      ["GET", "/api/tenant/support-grant"],
      ["GET", "/api/tenant/deletion"],
      ["POST", "/api/me/consent"],
      ["GET", "/api/me/sessions"],
      ["GET", "/api/me/export"],
      ["GET", "/api/me/assistants/connections"],
      ["GET", "/api/avatars/:id"],
      ["GET", "/api/phone-verifications"],
      ["GET", "/api/files/:id"],
      ["POST", "/api/channels"],
      ["GET", "/api/channels/:id/qr"],
      ["GET", "/api/channels/:id/webhook"],
      ["GET", "/api/channels/whatsapp-cloud/templates"],
      ["GET", "/api/channels/:id/verification-template"],
      ["GET", "/api/admin/tenants"],
      ["GET", "/api/portal/me"],
      ["GET", "/api/portal/customer"],
      ["GET", "/api/auth/get-session"],
      ["POST", "/api/auth-ext/sign-up"],
      ["POST", "/api/webhooks/email"],
      ["GET", "/api/assistants/activity"],
      ["POST", "/api/mcp"],
      ["GET", "/api/ai/threads"],
      ["GET", "/api/agents"],
      ["GET", "/api/knowledge/documents/:id"],
      ["POST", "/api/knowledge/bases"],
    ])("recusa %s %s", (method, path) => {
      const define = method === "GET" ? read : write;
      expect(() => define({ routes: { a: route(method, path) } })).toThrow(/^Ferramenta /);
    });

    it("deixa passar o que as consultas usam", () => {
      for (const path of [
        "/api/me",
        "/api/team",
        "/api/tags",
        "/api/custom-fields",
        "/api/channels",
        "/api/customers",
        "/api/customers/:id",
        "/api/inbox/conversations",
        "/api/inbox/conversations/:id/messages",
        "/api/tenant",
        "/api/audit",
        "/api/billing/subscription",
        "/api/knowledge/bases",
        "/api/knowledge/search",
      ]) {
        expect(() => read({ routes: { a: route("GET", path) } }), path).not.toThrow();
      }
    });
  });

  describe("escopo", () => {
    const portal = (changes: Loose = {}) =>
      read({
        scope: "portal",
        set: "portal",
        routes: { ficha: { method: "GET", path: "/api/portal/customer" } },
        ...changes,
      });

    it("portal: só consulta, só o conjunto dele, só rota nominal, sem permissão de equipe", () => {
      expect(portal().scope).toBe("portal");
      expect(() => portal({ routes: { a: route("GET", "/api/portal/me") } })).toThrow();
      expect(() => portal({ routes: { a: route("GET", "/api/customers") } })).toThrow();
      expect(() => portal({ set: "clientes" })).toThrow();
      expect(() => portal({ permission: "customer:read" })).toThrow();
      expect(() =>
        portal({ category: "write", routes: { a: route("POST", "/api/portal/customer") } }),
      ).toThrow();
    });

    it("plataforma: só consulta, só o conjunto dela, só rota nominal, sem permissão de equipe", () => {
      const platform = (changes: Loose = {}) =>
        read({
          scope: "platform",
          set: "plataforma",
          routes: { a: route("GET", "/api/admin/overview") },
          ...changes,
        });
      expect(platform().scope).toBe("platform");
      for (const path of ["/api/admin/portal-users", "/api/admin/audit", "/api/customers"] as const) {
        expect(() => platform({ routes: { a: route("GET", path) } }), path).toThrow(/PLATFORM_READABLE/);
      }
      expect(() => platform({ set: "organizacao" })).toThrow();
      expect(() => platform({ permission: "customer:read" })).toThrow();
      expect(() =>
        platform({ category: "write", routes: { a: route("POST", "/api/admin/plans") } }),
      ).toThrow();
    });

    it("ferramenta de organização não usa conjunto de outro escopo", () => {
      expect(() => read({ set: "plataforma" })).toThrow();
      expect(() => read({ set: "portal" })).toThrow();
    });
  });

  describe("entrada", () => {
    it.each(["tenant_id", "organization_id", "organizacao_id", "org", "user_id"])(
      "recusa o campo %s, também aninhado",
      (field) => {
        const value = idField("Id");
        expect(() => read({ input: { [field]: value } })).toThrow(field);
        expect(() =>
          read({
            input: { itens: z.array(z.strictObject({ [field]: value })).describe("Itens") },
          }),
        ).toThrow(field);
      },
    );

    it("passa pelo contrato portátil", () => {
      expect(() => read({ input: { a: z.string() } })).toThrow(/descrição/);
      expect(() => read({ input: { a: z.uuid().describe("Id") } })).toThrow();
    });
  });
});

describe("buildCatalog", () => {
  it("mantém a ordem e recusa nome repetido", () => {
    const a = read();
    const b = write();
    expect(buildCatalog([a], [b])).toEqual([a, b]);
    expect(() => buildCatalog([a], [b, read()])).toThrow(/listar_coisas.*repetido/);
  });
});
