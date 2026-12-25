import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/** Regras de import da camada de IA (`docs/specs/assistant-chat/spec-modelo.md`, "Arquivos"). */

const SRC = path.resolve(import.meta.dirname, "../..");
const files = readdirSync(SRC, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && /\.tsx?$/.test(entry.name))
  .map((entry) => {
    const full = path.join(entry.parentPath, entry.name);
    return { file: path.relative(SRC, full).replaceAll("\\", "/"), text: readFileSync(full, "utf8") };
  });
const code = files.filter(({ file }) => !/\.test\.tsx?$/.test(file));

const importsOf = (text: string) =>
  [...text.matchAll(/(?:from|import|import\()\s*["']([^"']+)["']/g)].map((match) => match[1] ?? "");
const isSdk = (name: string) =>
  name === "ai" || name.startsWith("ai/") || name.startsWith("@ai-sdk/") ||
  name.startsWith("@openrouter/");

/** Pacotes de provedor e a única pasta que pode importar cada um. */
const PROVIDER_PACKAGES: Record<string, string> = {
  "@openrouter/ai-sdk-provider": "openrouter",
  "@ai-sdk/anthropic": "anthropic",
  "@ai-sdk/openai": "openai",
  "@ai-sdk/xai": "xai",
  "@ai-sdk/google": "google",
};

const where = (test: (item: (typeof code)[number]) => boolean, list = code) =>
  list.filter(test).map(({ file }) => file);

describe("arquitetura da camada de IA", () => {
  it("lê o código do projeto", () => {
    expect(code.length).toBeGreaterThan(100);
    expect(where(({ file }) => file === "lib/ai/run.ts")).toHaveLength(1);
  });

  it("só src/lib/ai importa o AI SDK", () => {
    expect(
      where(({ file, text }) => !file.startsWith("lib/ai/") && importsOf(text).some(isSdk)),
    ).toEqual([]);
  });

  it("só a pasta do provedor importa o pacote dele, e nenhum pacote fica de fora desta lista", () => {
    for (const { file, text } of files) {
      for (const name of importsOf(text).filter(isSdk)) {
        if (name === "ai" || name.startsWith("ai/")) continue;
        expect(`${name} em ${file}`).toBe(
          `${name} em lib/ai/providers/${PROVIDER_PACKAGES[name]}/${path.basename(file)}`,
        );
      }
    }
  });

  it("só run.ts chama o modelo e abre a chave", () => {
    expect(where(({ text }) => /\b(streamText|generateText|streamObject|generateObject)\(/.test(text))).toEqual(["lib/ai/run.ts"]);
    expect(where(({ text }) => /\b(embed|embedMany)\(/.test(text))).toEqual(["lib/ai/run.ts"]);
    expect(where(({ text }) => /\.reveal\(\)/.test(text))).toEqual(["lib/ai/run.ts"]);
    expect(where(({ text }) => /\.createModel\(\{/.test(text))).toEqual(["lib/ai/run.ts"]);
    expect(where(({ text }) => /\.createEmbeddingModel\(\{/.test(text))).toEqual(["lib/ai/run.ts"]);
  });

  it("nenhuma ferramenta executada pelo provedor é usada", () => {
    const forbidden =
      /webSearch|web_search|googleSearch|google_search|codeExecution|code_execution|codeInterpreter|urlContext|url_context|fileSearch|webFetch|web_fetch|xSearch|computerUse|\.tools\b/i;

    expect(where(({ file, text }) => file.startsWith("lib/ai/providers/") && forbidden.test(text))).toEqual([]);
  });

  it("nenhum módulo de provedor lê o ambiente", () => {
    expect(
      where(
        ({ file, text }) =>
          file.startsWith("lib/ai/providers/") && /process\.env|getEnv|@\/lib\/env/.test(text),
      ),
    ).toEqual([]);
  });

  it("chave da plataforma só é lida em keys.ts, e decifrar chave de IA também", () => {
    const allowed = ["lib/ai/keys.ts", "lib/env.ts"];
    expect(
      where(
        ({ file, text }) =>
          !allowed.includes(file) && /(getEnv\(\)|env)\.AI_\w+_API_KEY|process\.env\.AI_/.test(text),
      ),
    ).toEqual([]);
    expect(
      where(
        ({ file, text }) =>
          file.startsWith("lib/ai/") && file !== "lib/ai/keys.ts" && /decryptSecret/.test(text),
      ),
    ).toEqual([]);
    // Fora da pasta, ninguém monta o `aad` das chaves de IA (`ai:<tenant>:<provedor>`).
    expect(
      where(({ file, text }) => file !== "lib/ai/keys.ts" && /[`"']ai:\$\{/.test(text)),
    ).toEqual([]);
  });

  it("nenhum id de modelo mora no código", () => {
    const modelId =
      /["'`](?:[a-z-]+\/)?(?:gpt-\d|claude-(?:opus|sonnet|haiku|fable|\d)|gemini-\d|grok-\d|llama-?\d|o\d-)/i;

    expect(where(({ text }) => modelId.test(text))).toEqual([]);
  });

  it("testing.ts é só dos testes", () => {
    expect(where(({ text }) => importsOf(text).some((name) => /lib\/ai\/testing$/.test(name)))).toEqual([]);
  });

  it("ninguém fora do dono toca as tabelas de IA", () => {
    const owners: Record<string, string[]> = {
      aiModel: ["lib/ai/catalog.ts", "lib/ai/seed.ts"],
      aiUsage: ["lib/ai/usage-store.ts"],
      aiUsageMonth: ["lib/ai/usage-store.ts"],
    };

    for (const [table, allowed] of Object.entries(owners)) {
      const touches = new RegExp(`(?:from|insert|update|delete|into|Join)\\(\\s*${table}\\b`);
      expect(where(({ text }) => touches.test(text)).filter((file) => !allowed.includes(file))).toEqual([]);
    }
  });
});
