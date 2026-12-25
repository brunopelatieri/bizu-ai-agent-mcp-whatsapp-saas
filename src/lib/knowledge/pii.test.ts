import { describe, expect, it } from "vitest";
import { scanPersonalData } from "@/lib/knowledge/pii";
import { PATTERN_INPUT_LIMIT } from "@/lib/privacy/patterns";

describe("scanPersonalData", () => {
  it("devolve cada tipo uma vez, na ordem fixa", () => {
    const text = "fale com a@b.com, CPF 529.982.247-25 e 529.982.247-25, (11) 98888-7777";

    expect(scanPersonalData(text)).toEqual(["cpf", "email", "phone"]);
  });

  it("varre o documento inteiro, além do teto de uma chamada", () => {
    const filler = "palavra ".repeat(PATTERN_INPUT_LIMIT / 4);

    expect(scanPersonalData(`${filler}CPF 529.982.247-25`)).toEqual(["cpf"]);
  });

  it("acha o dado que cai na divisa entre duas janelas", () => {
    for (let shift = -15; shift <= 2; shift += 1) {
      const text = `${"a ".repeat((PATTERN_INPUT_LIMIT + shift) / 2)} 529.982.247-25 fim`;

      expect(scanPersonalData(text)).toContain("cpf");
    }
  });

  it("texto sem dado pessoal não é sinalizado", () => {
    expect(scanPersonalData("Trocas em até 30 dias.")).toEqual([]);
  });
});
