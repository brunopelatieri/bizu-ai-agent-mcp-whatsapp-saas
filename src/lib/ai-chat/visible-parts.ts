import { decisionOf, isToolPart, toolNameOf } from "@/lib/ai-chat/decision-parts";
import { TOOLS } from "@/lib/tools/catalog";
import { readOutcomeText } from "@/lib/tools/outcome";

/**
 * As partes de uma mensagem gravada, como a tela as recebe. O resultado de uma ferramenta não sai: a tela
 * não o mostra, e a pessoa pode ter perdido o acesso depois da consulta. Passam só o código do que não deu
 * certo, enquanto ela alcança a base de conhecimento, de onde saíram os trechos ("Fontes") e, enquanto ela
 * alcança a ferramenta, o cartão de confirmação.
 */

const WRITES: ReadonlySet<string> = new Set(
  TOOLS.filter(({ category }) => category !== "read").map(({ name }) => name),
);

export type Visible = { sources: boolean; cards?: ReadonlySet<string> };

type Fields = Record<string, unknown>;

function sourcesOnly(result: Fields): Fields | null {
  const { trechos } = (result.third_party_content ?? {}) as { trechos?: unknown };
  if (!Array.isArray(trechos)) return null;

  return {
    third_party_content: {
      trechos: (trechos as Fields[]).map((excerpt) => {
        const { documento_id, documento, base_id, pagina } = (excerpt?.fonte ?? {}) as Fields;
        return { numero: excerpt?.numero, fonte: { documento_id, documento, base_id, pagina } };
      }),
    },
  };
}

export const visibleParts = (parts: readonly unknown[], { sources, cards }: Visible): unknown[] =>
  parts.map((part) => {
    if (!isToolPart(part)) return part;

    const card = cards?.has(toolNameOf(part)) ?? false;
    const { output, decision: _decision, ...sent } = part;
    // Os argumentos de uma escrita são o cadastro inteiro de alguém.
    const call = WRITES.has(toolNameOf(part)) && !card ? { ...sent, input: {} } : sent;
    if (output === undefined) return call;

    const decision = decisionOf(part);
    // Sem acesso, resta que houve uma decisão, e qual: nem o resumo nem o registro.
    const rest = decision
      ? { ...call, decision: card ? decision : { ...decision, title: "", lines: [], record: null } }
      : call;
    const result = readOutcomeText(output);
    const failed = typeof result.codigo === "string" && typeof result.mensagem === "string";
    const shown = failed
      ? {
          codigo: result.codigo,
          mensagem: result.mensagem,
          ...(card &&
            !decision &&
            result.confirmacao_id !== undefined && {
              confirmacao_id: result.confirmacao_id,
              resumo: result.resumo,
              vence_em: result.vence_em,
            }),
        }
      : sources
        ? sourcesOnly(result)
        : null;

    return shown ? { ...rest, output: JSON.stringify(shown) } : rest;
  });
