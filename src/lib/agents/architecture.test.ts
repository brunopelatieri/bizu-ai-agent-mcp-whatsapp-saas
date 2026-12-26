import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** O que o módulo dos agentes pode importar, e quem pode tocar as tabelas dele (`spec-execucao.md`). */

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
  code.filter(test).map(({ file }) => file).sort();
const inModule = (file: string) => file.startsWith("lib/agents/");

describe("arquitetura dos agentes", () => {
  it("não importa o SDK, provedor, o chat, o MCP nem a base de conhecimento", () => {
    const foreign =
      /^ai$|^ai\/|^@ai-sdk\/|^@openrouter\/|^@modelcontextprotocol\/|(^|\/)lib\/(ai\/providers|ai-chat|mcp|knowledge)(\/|$)/;

    expect(files(({ file }) => inModule(file)).length).toBeGreaterThan(15);
    expect(files(({ file, text }) => inModule(file) && importsOf(text).some((name) => foreign.test(name)))).toEqual([]);
  });

  it("só o executor chama o modelo, e só ele abre e fecha uma execução", () => {
    expect(files(({ file, text }) => inModule(file) && /\b(streamModel|generateModel|embedModel)\b/.test(text))).toEqual([
      "lib/agents/runner.ts",
    ]);
    expect(files(({ text }) => /\b(openRun|finishRun|addStep)\(/.test(text)).filter(inModule)).toEqual([
      "lib/agents/run-store.ts",
      "lib/agents/runner.ts",
    ]);
  });

  it("o executor não abre transação: nenhuma fica aberta enquanto o modelo ou a ferramenta trabalha", () => {
    for (const name of ["runner", "compose", "tree", "principal", "instructions"]) {
      const text = code.find(({ file }) => file === `lib/agents/${name}.ts`)?.text ?? "";
      expect(text.length, name).toBeGreaterThan(0);
      expect(text, name).not.toMatch(/withTenant|withPlatform|withScope|getDb|\.transaction\(/);
    }
    // E quem abre não chama modelo nem ferramenta.
    const opens = files(({ file, text }) => inModule(file) && /\b(withTenant|withPlatformScope)\(/.test(text));
    expect(opens).not.toContain("lib/agents/runner.ts");
    for (const { file, text } of code.filter(({ file }) => opens.includes(file))) {
      expect(text, file).not.toMatch(/\b(runTool|toAiSdkTools|streamModel)\b/);
    }
  });

  it("as tabelas de execução têm um dono, fora a LGPD", () => {
    expect(files(({ file, text }) => !file.startsWith("db/") && /\bagentRun(Step)?\b/.test(text))).toEqual([
      "lib/agents/run-store.ts",
      "lib/lgpd/agent-data.ts",
    ]);
  });
});
