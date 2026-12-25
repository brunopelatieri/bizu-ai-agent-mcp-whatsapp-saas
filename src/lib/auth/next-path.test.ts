import { describe, expect, it } from "vitest";
import { needsPageLoad, safeNextPath } from "@/lib/auth/next-path";

describe("safeNextPath", () => {
  it("mantém caminhos internos, com query", () => {
    expect(safeNextPath("/app/equipe?aba=convites")).toBe(
      "/app/equipe?aba=convites",
    );
  });

  it.each([
    null,
    undefined,
    "",
    "app",
    "https://evil.example",
    "//evil.example",
    "/\\evil.example",
    "/app\\..\\evil",
    "/\t/evil.example",
    "/\n/evil.example",
  ])("cai no padrão com %s", (next) => {
    expect(safeNextPath(next)).toBe("/app");
  });
});

describe("needsPageLoad", () => {
  it("só o pedido de autorização sai do roteador", () => {
    expect(needsPageLoad("/api/auth/oauth2/authorize?client_id=x")).toBe(true);
    for (const path of ["/app", "/api/me/export", "/api/auth/oauth2/authorized", "/login"]) {
      expect(needsPageLoad(path)).toBe(false);
    }
  });
});
