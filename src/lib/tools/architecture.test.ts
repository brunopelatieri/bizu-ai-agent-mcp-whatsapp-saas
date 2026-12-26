import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** O que mantém o núcleo de ferramentas de pé sem o MCP, e o catálogo sem atalhos (`tech/37-ferramentas.md`). */

const SRC = path.resolve(import.meta.dirname, "../..");
const code = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name))
  .map((entry) => {
    const full = path.join(entry.parentPath, entry.name);
    const text = readFileSync(full, "utf8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
    return { file: path.relative(SRC, full).replaceAll("\\", "/"), text };
  });

const importsOf = (text: string) =>
  [...text.matchAll(/(?:from|import|import\()\s*["']([^"']+)["']/g)].map((match) => match[1] ?? "");
const files = (test: (item: (typeof code)[number]) => boolean) =>
  code.filter(test).map(({ file }) => file);
const inCore = (file: string) => file.startsWith("lib/tools/");
const inCatalog = (file: string) => file.startsWith("lib/tools/catalog/");

describe("arquitetura do núcleo de ferramentas", () => {
  it("lê o núcleo", () => {
    expect(files(({ file }) => inCore(file)).length).toBeGreaterThan(8);
    expect(files(({ file }) => inCatalog(file))).toContain("lib/tools/catalog/index.ts");
  });

  it("só o despachante cria principal, em todo o projeto", () => {
    expect(
      files(({ file, text }) => file !== "lib/auth/principal.ts" && /\brunAs\b/.test(text)),
    ).toEqual(["lib/tools/dispatcher.ts"]);
  });

  it("não conhece o MCP, o chat nem os agentes, e não lê variável deles", () => {
    const foreign = /(^|\/)(lib\/(mcp|ai|ai-chat|agents|knowledge))(\/|$)|^@modelcontextprotocol\/|^ai$|^@ai-sdk\//;
    expect(
      files(({ file, text }) => inCore(file) && importsOf(text).some((name) => foreign.test(name))),
    ).toEqual([]);
    expect(files(({ file, text }) => inCore(file) && /\b(MCP|AI|AGENTS|KNOWLEDGE)_[A-Z]/.test(text))).toEqual([]);
  });

  it("a ferramenta só fala pelo ctx: sem banco, rede, ambiente nem sessão", () => {
    const allowed = /^(zod$|@\/lib\/)/;
    const denied = /^@\/lib\/(env|audit|storage|email|mcp|ai)(\/|$)|^@\/lib\/auth\/(server|portal|principal)|^@\/lib\/tools\/(registry|dispatcher|call-store|testing)$/;
    const isType = (text: string, name: string) =>
      new RegExp(`import type [^;]*from "${name.replaceAll("/", "\\/")}"`).test(text);
    expect(
      code
        .filter(({ file }) => inCatalog(file))
        .flatMap(({ file, text }) =>
          importsOf(text)
            .filter((name) => (!allowed.test(name) || denied.test(name)) && !isType(text, name))
            .map((name) => `${file}: ${name}`),
        ),
    ).toEqual([]);
    expect(
      files(({ file, text }) => inCatalog(file) && /\bfetch\(|\bprocess\.|\bimport\(|\beval\(|\bconsole\./.test(text)),
    ).toEqual([]);
  });

  it("só call-store insere em tool_call", () => {
    expect(files(({ text }) => /\btoolCall\b/.test(text)).sort()).toEqual(
      expect.arrayContaining(["db/schema/tools.ts", "lib/tools/call-store.ts"]),
    );
    expect(files(({ text }) => /\.insert\(toolCall\)/.test(text))).toEqual([
      "lib/tools/call-store.ts",
    ]);
  });

  it("só confirmation-store abre e consome confirmação", () => {
    expect(files(({ text }) => /\.(insert|update)\(toolConfirmation\)/.test(text))).toEqual([
      "lib/tools/confirmation-store.ts",
    ]);
  });

  it("só approval-store abre e decide pedido de exclusão", () => {
    expect(files(({ text }) => /\.(insert|update)\(toolApproval\)/.test(text))).toEqual([
      "lib/tools/approval-store.ts",
    ]);
  });

  it("só uma rota de clique decide, com a sessão da pessoa", () => {
    const users = (name: string) =>
      files(({ file, text }) => file !== "lib/tools/approval.ts" && new RegExp(`\\b${name}\\b`).test(text));
    // Uma origem nova (o chat, na fase AC5) entra aqui de propósito, com a revisão dela.
    // Nenhum a mais: sem o módulo MCP, não sobra usuário nenhum.
    const beyond = (name: string, allowed: string[]) => users(name).filter((file) => !allowed.includes(file));
    expect(beyond("decideApproval", ["lib/mcp/approvals.ts"])).toEqual([]);
    expect(beyond("asPerson", ["lib/tools/as-person.ts", "lib/mcp/approval-routes.ts"])).toEqual([]);
    expect(users("withAuditOrigin")).toEqual(["lib/audit.ts"]);
  });
});
