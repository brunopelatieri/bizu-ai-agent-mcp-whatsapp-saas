import { describe, expect, it } from "vitest";
import { api } from "@/api/app";
import {
  APPROVABLE_ROUTES,
  assertRoute,
  DELETE_OUTSIDE_DELETE,
  INBOX_WRITABLE,
  isInboxWrite,
  isPlatformRead,
  paramsOf,
} from "@/lib/tools/routes";
import type { DeclaredRoute } from "@/lib/tools/types";

/**
 * A lista negra contra as rotas **de verdade**. Rota nova que grava nasce alcançável por uma ferramenta:
 * aqui ela falha até alguém a pôr em `BLOCKED_ROUTES` ou nesta lista, com os olhos abertos.
 */

const routes = [
  ...new Map(
    api.routes
      .filter(({ method, path }) => method !== "ALL" && path.startsWith("/api/") && !path.includes("*"))
      .map(({ method, path }) => [`${method} ${path}`, { method, path }]),
  ).values(),
];

const reachable = ({ method, path }: { method: string; path: string }) => {
  const params = Object.fromEntries(paramsOf(path).map((name) => [name, "uuid" as const]));
  try {
    assertRoute({ method, path, params } as DeclaredRoute, "tenant");
    return true;
  } catch {
    return false;
  }
};

/** **Escrita à mão.** Tudo o que grava e uma ferramenta de escrita pode declarar. */
const WRITABLE = [
  "PATCH /api/custom-fields/:id",
  "PATCH /api/customers/:id",
  "PATCH /api/inbox/contacts/:id",
  "PATCH /api/tags/:id",
  "POST /api/custom-fields",
  "POST /api/customers",
  "POST /api/inbox/contacts/:id/customer",
  "POST /api/inbox/contacts/:id/link",
  "POST /api/inbox/conversations/:id/assign",
  "POST /api/inbox/conversations/:id/claim",
  "POST /api/inbox/conversations/:id/read",
  "POST /api/inbox/conversations/:id/status",
  "POST /api/tags",
  "PUT /api/custom-fields/order",
  "PUT /api/customers/:id/tags/:tagId",
  "PUT /api/inbox/messages/:id/favorite",
];

describe("lista negra contra as rotas da API", () => {
  it("lê as rotas", () => {
    expect(routes.length).toBeGreaterThan(100);
  });

  it("o que grava e é alcançável está escrito à mão", () => {
    const writes = routes.filter((route) => !["GET", "DELETE"].includes(route.method) && reachable(route));
    expect(writes.map(({ method, path }) => `${method} ${path}`).sort()).toEqual(WRITABLE);
  });

  it("na caixa de entrada, a guarda da rota abre só o que uma ferramenta pode declarar, menos marcar como lida", () => {
    expect([...INBOX_WRITABLE].sort()).toEqual(
      WRITABLE.filter((route) => route.includes("/api/inbox/") && !route.endsWith("/read")),
    );
  });

  it("a guarda da caixa de entrada casa o pedido inteiro: outro método, sufixo ou codificação não passa", () => {
    const id = "44444444-4444-4444-8444-444444444444";
    const requests = INBOX_WRITABLE.map((route) => route.replace(":id", id).split(" ") as [string, string]);
    for (const [method, path] of requests) {
      expect(isInboxWrite(method, path)).toBe(true);
      // A conexão da plataforma segue só com `GET`.
      expect(isPlatformRead(method, path)).toBe(false);
      for (const other of ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].filter((name) => name !== method)) {
        expect(isInboxWrite(other, path), `${other} ${path}`).toBe(false);
      }
      const variants = [`${path}/`, `/${path}`, `${path}/x`, `${path}?x=1`, `${path}%2f`, `${path}\n`];
      for (const variant of [...variants, path.replace(id, "x"), path.replace(id, `${id}/../${id}`)]) {
        expect(isInboxWrite(method, variant), variant).toBe(false);
      }
    }
    for (const action of ["messages", "transfer", "read", "template"]) {
      expect(isInboxWrite("POST", `/api/inbox/conversations/${id}/${action}`), action).toBe(false);
    }
  });

  it("o DELETE alcançável é só o nominal", () => {
    const deletes = routes.filter((route) => route.method === "DELETE" && reachable(route));
    expect(deletes.map(({ path }) => path).sort()).toEqual(
      [...APPROVABLE_ROUTES, ...Object.keys(DELETE_OUTSIDE_DELETE)].sort(),
    );
  });

  it.each(["agents", "ai", "assistants", "admin", "portal", "auth", "files", "invitations", "webhooks"])(
    "nada de /api/%s",
    (area) => {
      expect(routes.filter((route) => route.path.startsWith(`/api/${area}/`) && reachable(route))).toEqual([]);
    },
  );

  it("da base de conhecimento, só ver a lista de bases e buscar", () => {
    const open = routes.filter((route) => route.path.startsWith("/api/knowledge/") && reachable(route));
    for (const { method, path } of open) {
      expect(method).toBe("GET");
      expect(["/api/knowledge/bases", "/api/knowledge/search"]).toContain(path);
    }
  });
});
