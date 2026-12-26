import { describe, expect, it } from "vitest";
import { visibleParts } from "@/lib/ai-chat/visible-parts";

const tool = (output: unknown) => ({
  type: "tool-buscar",
  title: "Buscar",
  state: "output-available",
  input: { busca: "ana" },
  output: typeof output === "string" ? output : JSON.stringify(output),
});
const outputOf = (output: unknown, sources = true) =>
  (visibleParts([tool(output)], { sources })[0] as { output?: string }).output;

const fonte = { documento_id: "d", documento: "Manual", base_id: "b", pagina: 2 };
const search = {
  third_party_content: { trechos: [{ numero: 1, texto: "SEGREDO", relevancia: 1, fonte: { ...fonte, base: "Casa" } }] },
};

describe("o que a tela recebe de uma conversa gravada", () => {
  it("o resultado não sai, o resto da parte fica", () => {
    const [part] = visibleParts([tool({ itens: [{ nome: "SEGREDO" }] })], { sources: true });
    expect(part).toEqual({
      type: "tool-buscar",
      title: "Buscar",
      state: "output-available",
      input: { busca: "ana" },
    });
    expect(outputOf('{"itens":["SEGREDO … [resultado cortado')).toBeUndefined();
  });

  it("de uma recusa, só o código e a mensagem", () => {
    const refusal = { codigo: "sem_permissao", mensagem: "Sem acesso.", motivo: "X", dica: "Y" };
    expect(JSON.parse(outputOf(refusal) ?? "")).toEqual({ codigo: "sem_permissao", mensagem: "Sem acesso." });
  });

  it("de uma busca na base, só a origem, e só com o acesso à base", () => {
    expect(JSON.parse(outputOf(search) ?? "")).toEqual({
      third_party_content: { trechos: [{ numero: 1, fonte }] },
    });
    expect(outputOf(search, false)).toBeUndefined();
  });

  it("texto e anexo passam como estão", () => {
    const parts = [{ type: "text", text: "oi" }, { type: "file", filename: "a.pdf" }];
    expect(visibleParts(parts, { sources: false })).toEqual(parts);
  });
});
