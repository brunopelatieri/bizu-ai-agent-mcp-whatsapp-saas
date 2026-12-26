import { AGENT_EXAMPLE_LIMITS } from "@/lib/agents/limits";
import { findCredentials } from "@/lib/privacy/patterns";
import { exampleBodySchema, type ImportRefusal } from "@/lib/schemas/agent-tuning";
import { TenantRuleError } from "@/lib/tenant/errors";
import type { ExampleText } from "./examples";

/**
 * Um arquivo JSONL de exemplos. Cada linha é `{"input","output"}` ou o formato de conversa
 * `{"messages":[...]}`, com uma mensagem `user` e uma `assistant` (a de sistema é ignorada). Linha ruim
 * não derruba o arquivo: é recusada com o número dela, e o texto não volta na resposta.
 */

type Message = { role?: unknown; content?: unknown };

const fromMessages = (messages: unknown) => {
  if (!Array.isArray(messages)) return null;
  const turns = (messages as Message[]).filter((message) => message?.role !== "system");
  const [user, assistant] = turns;

  return turns.length === 2 && user?.role === "user" && assistant?.role === "assistant"
    ? { input: user.content, output: assistant.content }
    : null;
};

function readLine(line: string): ExampleText | ImportRefusal["reason"] {
  let value: unknown;
  try {
    value = JSON.parse(line);
  } catch {
    return "json";
  }
  if (!value || typeof value !== "object") return "format";
  const pair = "messages" in value ? fromMessages(value.messages) : value;
  const parsed = exampleBodySchema.safeParse(pair);
  if (!parsed.success) {
    return parsed.error.issues.some(({ code }) => code === "too_big") ? "too_long" : "format";
  }

  const { input, output } = parsed.data;
  return findCredentials(input).length || findCredentials(output).length
    ? "credential"
    : parsed.data;
}

export function parseExamples(content: string) {
  const lines = content
    .split("\n")
    .map((text, index) => ({ text: text.trim(), line: index + 1 }))
    .filter(({ text }) => text);
  if (lines.length === 0 || lines.length > AGENT_EXAMPLE_LIMITS.importLines) {
    throw new TenantRuleError(
      400,
      "AGENT_EXAMPLE_IMPORT_SIZE",
      `O arquivo precisa ter de 1 a ${AGENT_EXAMPLE_LIMITS.importLines} linhas.`,
    );
  }

  const accepted: ExampleText[] = [];
  const refused: ImportRefusal[] = [];
  for (const { text, line } of lines) {
    const read = readLine(text);
    if (typeof read === "string") refused.push({ line, reason: read });
    else accepted.push(read);
  }

  return { accepted, refused };
}
