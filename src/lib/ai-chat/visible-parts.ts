/**
 * As partes de uma mensagem gravada, como a tela as recebe. O resultado de uma ferramenta não sai: a tela
 * não o mostra, e a pessoa pode ter perdido o acesso depois da consulta. Passam só o código do que não deu
 * certo e, enquanto ela alcança a base de conhecimento, de onde saíram os trechos ("Fontes").
 */

type Part = { type?: unknown; output?: unknown };
type Fields = Record<string, unknown>;

const isTool = ({ type }: Part) =>
  type === "dynamic-tool" || (typeof type === "string" && type.startsWith("tool-"));

function parsed(output: unknown): Fields {
  try {
    const value: unknown = typeof output === "string" ? JSON.parse(output) : output;
    return typeof value === "object" && value !== null ? (value as Fields) : {};
  } catch {
    // Resultado cortado na gravação.
    return {};
  }
}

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

export const visibleParts = (parts: readonly unknown[], { sources }: { sources: boolean }): unknown[] =>
  (parts as Part[]).map((part) => {
    if (!isTool(part) || part.output === undefined) return part;

    const { output, ...rest } = part;
    const result = parsed(output);
    const failed = typeof result.codigo === "string" && typeof result.mensagem === "string";
    const shown = failed
      ? { codigo: result.codigo, mensagem: result.mensagem }
      : sources
        ? sourcesOnly(result)
        : null;

    return shown ? { ...rest, output: JSON.stringify(shown) } : rest;
  });
