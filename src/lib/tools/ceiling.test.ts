import { describe, expect, it } from "vitest";
import { isPersonal, offeredSets, setsInCeiling } from "@/lib/tools/ceiling";

const SETS = ["clientes", "atendimento", "organizacao", "conhecimento"] as const;

describe("teto de áreas", () => {
  it("área de módulo desligado não é oferecida", () => {
    expect(offeredSets(SETS, { conhecimento: true })).toEqual(SETS);
    expect(offeredSets(SETS, { conhecimento: false })).toEqual(["clientes", "atendimento", "organizacao"]);
  });

  it("vale só o que o teto liga e o servidor oferece", () => {
    const ceiling = { sets: ["basico", "organizacao", "conhecimento", "plataforma"], personalDataEnabled: true };
    expect(setsInCeiling(SETS, ceiling)).toEqual(["organizacao", "conhecimento"]);
    expect(setsInCeiling(offeredSets(SETS, { conhecimento: false }), ceiling)).toEqual(["organizacao"]);
    expect(setsInCeiling(SETS, { sets: [], personalDataEnabled: true })).toEqual([]);
  });

  it("sem o interruptor, nenhuma área com dado pessoal passa", () => {
    expect(setsInCeiling(SETS, { sets: SETS, personalDataEnabled: false })).toEqual(["organizacao"]);
    expect(SETS.filter(isPersonal)).toEqual(["clientes", "atendimento", "conhecimento"]);
  });
});
