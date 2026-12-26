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

  describe("cartão de confirmação", () => {
    const request = {
      codigo: "confirmacao_pendente",
      mensagem: "m",
      dica: "PARA O MODELO",
      confirmacao_id: "c",
      resumo: { titulo: "Criar", linhas: ["NOME"] },
      vence_em: "2026-12-26T12:00:00.000Z",
    };
    const see = (part: object, cards?: ReadonlySet<string>) =>
      JSON.stringify(visibleParts([part], { sources: true, cards }));
    const mine = new Set(["buscar"]);

    it("o pedido sai inteiro para quem alcança a ferramenta, sem o que era do modelo", () => {
      expect(see(tool(request), mine)).toContain("NOME");
      expect(see(tool(request), mine)).not.toContain("PARA O MODELO");
      for (const text of [see(tool(request)), see(tool(request), new Set(["outra"]))]) {
        expect(text).not.toMatch(/NOME|confirmacao_id/);
      }
    });

    it("decidido: sem a ferramenta, resta só que houve uma decisão", () => {
      const decision = {
        id: "c", title: "Criar", lines: ["NOME"], status: "executed", code: null, at: "x",
        record: { kind: "customer", id: "r1" },
      };
      const part = { ...tool({ cliente: "SEGREDO" }), decision };
      expect(see(part, mine)).toMatch(/NOME.*r1/);
      expect(see(part, mine)).not.toContain("SEGREDO");
      expect(see(part)).toContain('"status":"executed"');
      expect(see(part)).not.toMatch(/NOME|r1|SEGREDO/);
    });
  });

  it("os argumentos de uma escrita só saem para quem alcança a ferramenta", () => {
    const part = { type: "tool-criar_cliente", state: "input-available", input: { documento: "123" } };
    const see = (cards?: ReadonlySet<string>) => JSON.stringify(visibleParts([part], { sources: true, cards }));
    expect(see(new Set(["criar_cliente"]))).toContain("123");
    expect(see()).not.toContain("123");
  });

  it("texto e anexo passam como estão", () => {
    const parts = [{ type: "text", text: "oi" }, { type: "file", filename: "a.pdf" }];
    expect(visibleParts(parts, { sources: false })).toEqual(parts);
  });
});
