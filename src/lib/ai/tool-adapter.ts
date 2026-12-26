import { isStepCount, jsonSchema, type Tool, type ToolSet } from "ai";
import { logError } from "@/api/log";
import type { StreamModelInput } from "@/lib/ai/run";
import { getEnv } from "@/lib/env";
import { toolError } from "@/lib/tools/errors";
import { textForModel, waitsForPerson } from "@/lib/tools/outcome";
import { runTool, type ToolEnv } from "@/lib/tools/registry";
import type { DefinedTool, JsonSchema, Outcome } from "@/lib/tools/types";

/**
 * Do núcleo de ferramentas para o formato do AI SDK (`docs/context/tech/37-ferramentas.md`). Não conhece
 * nome de ferramenta nem de conjunto: recebe o que `selectTools` devolveu, e quem autoriza é a rota.
 */

export type AdapterOptions = {
  /**
   * Quem age e o que alcança **agora**: relido antes de cada chamada (C34). `null`: o que autorizou o
   * turno não vale mais, e a ferramenta não roda.
   */
  env: () => Promise<ToolEnv | null>;
  /** Chamadas aceitas nesta lista. As de um passo rodam juntas, e a parada só age entre passos. */
  maxCalls: number;
  /** Destas, quantas podem não ser consulta. Ausente: só o teto acima. */
  maxWrites?: number;
  /** Bytes devolvidos ao modelo, somados. O resultado que não couber vira erro, e o turno segue. */
  maxOutputBytes: number;
  /** Aguardado depois de cada chamada, com o texto que foi ao modelo. Quem chama trata a própria falha. */
  onCall?(call: AdapterCall): Promise<void>;
};

export type AdapterCall = {
  tool: DefinedTool;
  args: unknown;
  outcome: Outcome;
  text: string;
  durationMs: number;
};

/** O código de confirmação nunca vale fora do MCP: o modelo nem vê o campo. */
function withoutConfirmation(schema: JsonSchema): JsonSchema {
  const { confirmacao: _code, ...properties } = (schema.properties ?? {}) as Record<string, unknown>;
  const required = (schema.required as string[] | undefined)?.filter((name) => name !== "confirmacao");
  return { ...schema, properties, ...(required && { required }) };
}

export function toAiSdkTools(
  selected: readonly DefinedTool[],
  { env, maxCalls, maxWrites = maxCalls, maxOutputBytes, onCall }: AdapterOptions,
): ToolSet {
  let calls = 0;
  let writes = 0;
  let bytes = 0;
  /** Um pedido esperando a pessoa por mensagem: os outros do mesmo passo nem abrem. */
  let waiting = false;
  let lastWrite: Promise<unknown> = Promise.resolve();

  /** As chamadas de um passo rodam juntas; as que não são consulta, uma depois da outra. */
  function inTurn(run: () => Promise<Outcome>): Promise<Outcome> {
    const next = lastWrite.then(async () => {
      if (waiting) return toolError("aguardando_decisao");
      const outcome = await run();
      waiting = waitsForPerson(textForModel(outcome));
      return outcome;
    });
    lastWrite = next.catch(() => {});
    return next;
  }

  async function answer(tool: DefinedTool, args: unknown, signal?: AbortSignal): Promise<Outcome> {
    calls += 1;
    if (tool.category !== "read") writes += 1;
    if (calls > maxCalls || (tool.category !== "read" && writes > maxWrites)) {
      return toolError("limite_de_chamadas", {
        motivo: "Esta mensagem já usou todas as chamadas que podia.",
        dica: "Responda com o que já tem e diga o que faltou.",
      });
    }
    const current = await env();
    // O turno pode ter sido parado enquanto o acesso era relido.
    if (!current || signal?.aborted) {
      return toolError("sem_permissao", { motivo: "O acesso mudou durante a resposta." });
    }
    return runTool(tool, args, current);
  }

  return Object.fromEntries(
    selected.map((tool): [string, Tool] => [
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        // Sem validação aqui: `runTool` valida e responde com o campo e a dica.
        inputSchema: jsonSchema(withoutConfirmation(tool.jsonSchema)),
        // Nunca lança: o texto de um erro solto iria ao modelo.
        execute: async (args: unknown, { abortSignal }: { abortSignal?: AbortSignal }) => {
          const startedAt = performance.now();
          const run = () => answer(tool, args, abortSignal);
          let outcome = await (tool.category === "read" ? run() : inTurn(run)).catch((error: unknown) => {
            logError(`Falha ao preparar a ferramenta ${tool.name}`, error);
            return toolError("erro_interno");
          });
          let text = textForModel(outcome);
          const size = Buffer.byteLength(text);
          // O pedido já está gravado: trocá-lo por um erro o deixaria sem cartão. Ele tem teto próprio.
          if (bytes + size > maxOutputBytes && !waitsForPerson(text)) {
            outcome = toolError("resposta_grande_demais", {
              motivo: "O resultado não cabe no que esta mensagem ainda pode ler.",
              dica: "Peça menos itens ou responda com o que já tem.",
            });
            text = textForModel(outcome);
          } else {
            bytes += size;
          }
          await onCall?.({
            tool,
            args,
            outcome,
            text,
            durationMs: Math.round(performance.now() - startedAt),
          });
          return text;
        },
      },
    ]),
  );
}

/** As paradas de um turno com ferramentas: passos, chamadas e um pedido esperando a pessoa. */
export const toolStops = (
  maxCalls: number,
  maxSteps = getEnv().AI_MAX_STEPS,
): NonNullable<StreamModelInput["stopWhen"]> => [
  isStepCount(maxSteps),
  ({ steps }) => steps.reduce((total, step) => total + step.toolCalls.length, 0) >= maxCalls,
  ({ steps }) => steps.at(-1)?.toolResults.some(({ output }) => waitsForPerson(output)) ?? false,
];
