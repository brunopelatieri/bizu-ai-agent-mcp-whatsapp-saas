import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** O que a autorização dos assistentes não pode deixar acontecer sem uma revisão (`tech/31-mcp.md`). */

const SRC = path.resolve(import.meta.dirname, "../..");
const code = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
  .map((entry) => {
    const full = path.join(entry.parentPath, entry.name);
    return { file: path.relative(SRC, full).replaceAll("\\", "/"), text: readFileSync(full, "utf8") };
  });

const importsOf = (text: string) =>
  [...text.matchAll(/(?:from|import|import\()\s*["']([^"']+)["']/g)].map((match) => match[1] ?? "");
/** Comentário pode citar o nome; código, não. */
const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
const where = (test: (item: (typeof code)[number]) => boolean) =>
  code.filter(test).map(({ file }) => file);

describe("arquitetura do MCP", () => {
  it("lê o código do projeto", () => {
    expect(code.length).toBeGreaterThan(100);
    expect(where(({ file }) => file === "lib/auth/principal.ts")).toHaveLength(1);
  });

  it("só o despachante de ferramentas cria principal", () => {
    // O despachante é da fase M2: até lá, ninguém chama `runAs`.
    expect(
      where(({ file, text }) => file !== "lib/auth/principal.ts" && /\brunAs\b/.test(withoutComments(text))),
    ).toEqual([]);
  });

  it("só o módulo importa o provedor OAuth e o SDK do MCP", () => {
    const own = /^@better-auth\/(mcp|cimd|oauth-provider)(\/|$)|^@modelcontextprotocol\//;
    expect(
      where(
        ({ file, text }) => !file.startsWith("lib/mcp/") && importsOf(text).some((name) => own.test(name)),
      ),
    ).toEqual([]);
  });

  it("ninguém importa o módulo, fora da descoberta", () => {
    expect(
      where(
        ({ file, text }) =>
          !file.startsWith("lib/mcp/") && importsOf(text).some((name) => /(^|\/)lib\/mcp(\/|$)/.test(name)),
      ),
    ).toEqual([]);
  });

  it("nada que faça um token valer como sessão", () => {
    const imports = /import\s*(?:type\s*)?\{([^}]*)\}\s*from\s*["']better-auth\/plugins[^"']*["']/g;
    expect(
      where(({ text }) => [...text.matchAll(imports)].some((match) => /\bbearer\b/.test(match[1] ?? ""))),
    ).toEqual([]);
    expect(where(({ text }) => /\b(requireMcpAuth|enableSessionForAPIKeys)\b/.test(text))).toEqual([]);
  });

  it("os plugins do provedor entram só na instância da equipe", () => {
    expect(where(({ text }) => /\bmcpAuthPlugins\(\)/.test(text))).toEqual(["lib/auth/server.ts"]);
  });

  it("a parte do Better Auth não importa as guardas nem a instância, que a importam", () => {
    const reached = new Set<string>();
    const visit = (file: string) => {
      if (reached.has(file)) return;
      reached.add(file);
      const text = code.find((item) => item.file === file)?.text ?? "";
      for (const name of importsOf(text)) if (name.startsWith("@/lib/mcp/")) visit(`${name.slice(2)}.ts`);
    };
    visit("lib/mcp/auth.ts");
    const names = [...reached].flatMap((file) => importsOf(code.find((item) => item.file === file)?.text ?? ""));
    expect(names.filter((name) => name === "@/lib/auth/server" || name === "@/api/auth")).toEqual([]);
  });
});
