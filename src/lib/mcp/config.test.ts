import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetEnvForTests } from "@/lib/env";
import { allowedClient, allowedDcrRedirect, allowedOrigin, stillAllowed } from "@/lib/mcp/config";

/** O mínimo que `getEnv` exige; nada aqui é segredo. */
const base = {
  APP_URL: "http://localhost:5173",
  DATABASE_URL: "postgresql://app@localhost/x",
  DIRECT_URL: "postgresql://owner@localhost/x",
  BETTER_AUTH_SECRET: "a".repeat(32),
  CREDENTIALS_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
  AUDIT_SALT: "sal-de-teste-com-tamanho",
  SMTP_HOST: "localhost",
};

beforeEach(() => {
  for (const [name, value] of Object.entries(base)) vi.stubEnv(name, value);
  vi.stubEnv("MCP_ALLOWED_CLIENTS", "https://claude.ai,https://chatgpt.com");
  vi.stubEnv("MCP_DCR_ORIGINS", "https://grok.com");
  resetEnvForTests();
});
afterEach(() => {
  vi.unstubAllEnvs();
  resetEnvForTests();
});

describe("lista de aplicativos", () => {
  it("vale a origem exata, em https e sem credencial", () => {
    expect(allowedClient("https://claude.ai/oauth/x")).toBe(true);
    for (const url of [
      "http://claude.ai/oauth/x",
      "https://claude.ai:8443/x",
      "https://sub.claude.ai/x",
      "https://claude.ai.malicioso.example/x",
      "https://claude.ai@malicioso.example/x",
      "https://pessoa@claude.ai/x",
      "https://malicioso.example/?https://claude.ai",
      "javascript:alert(1)",
      "claude.ai",
      "",
    ]) {
      expect(allowedClient(url), url).toBe(false);
    }
  });

  it("a lista do registro dinâmico é outra", () => {
    expect(allowedDcrRedirect("https://grok.com/volta")).toBe(true);
    expect(allowedDcrRedirect("https://claude.ai/volta")).toBe(false);
    expect(allowedClient("https://grok.com/x")).toBe(false);
  });

  it("conexão antiga cai quando a origem sai da lista", () => {
    const claude = { clientId: "https://claude.ai/oauth/x", appOrigin: "https://claude.ai" };
    const grok = { clientId: "abc", appOrigin: "https://grok.com" };
    expect([stillAllowed(claude), stillAllowed(grok)]).toEqual([true, true]);
    vi.stubEnv("MCP_ALLOWED_CLIENTS", "");
    vi.stubEnv("MCP_DCR_ORIGINS", "");
    resetEnvForTests();
    expect([stillAllowed(claude), stillAllowed(grok)]).toEqual([false, false]);
  });

  it("Origin do navegador: app e aplicativos da lista", () => {
    expect(allowedOrigin("https://claude.ai")).toBe(true);
    expect(allowedOrigin("null")).toBe(false);
    expect(allowedOrigin("https://malicioso.example")).toBe(false);
  });
});
