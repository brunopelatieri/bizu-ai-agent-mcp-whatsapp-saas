import { afterEach, describe, expect, it, vi } from "vitest";
import { availableSets, effectiveAccess, withinCeiling } from "@/lib/mcp/sets";

const env = vi.hoisted(() => ({ KNOWLEDGE_ENABLED: true }));
vi.mock("@/lib/env", () => ({ getEnv: () => env }));

afterEach(() => {
  env.KNOWLEDGE_ENABLED = true;
});

const none = { writeEnabled: false, deleteEnabled: false, sets: [] as string[] };
const closed = { ...none, personalDataEnabled: false };
const open = {
  writeEnabled: true,
  deleteEnabled: true,
  sets: ["clientes", "atendimento", "organizacao", "conhecimento"],
  personalDataEnabled: true,
};
const ALL = ["mcp:read", "mcp:write", "mcp:delete"];

describe("withinCeiling", () => {
  it("consultar sem área cabe em qualquer teto", () => {
    expect(withinCeiling(none, closed)).toBe(true);
  });

  it("um item acima do teto recusa tudo", () => {
    expect(withinCeiling({ ...none, writeEnabled: true }, closed)).toBe(false);
    expect(withinCeiling({ ...none, deleteEnabled: true }, { ...closed, writeEnabled: true })).toBe(false);
    expect(withinCeiling({ ...none, sets: ["organizacao", "clientes"] }, { ...closed, sets: ["organizacao"] })).toBe(false);
  });

  it.each(["clientes", "atendimento", "conhecimento"])(
    "%s pede também o interruptor de dado pessoal",
    (set) => {
      expect(withinCeiling({ ...none, sets: [set] }, { ...open, personalDataEnabled: false })).toBe(false);
      expect(withinCeiling({ ...none, sets: [set] }, open)).toBe(true);
    },
  );
});

describe("effectiveAccess", () => {
  it("é a interseção de conexão, teto e escopo", () => {
    const asked = { writeEnabled: true, deleteEnabled: true, sets: ["clientes"] };
    expect(effectiveAccess(asked, open, ALL)).toEqual({
      canWrite: true,
      canRequestDelete: true,
      sets: ["basico", "clientes"],
    });
    expect(effectiveAccess(asked, open, ["mcp:read"])).toMatchObject({
      canWrite: false,
      canRequestDelete: false,
    });
    expect(effectiveAccess(asked, closed, ALL)).toEqual({
      canWrite: false,
      canRequestDelete: false,
      sets: ["basico"],
    });
    expect(effectiveAccess(none, open, ALL).sets).toEqual(["basico"]);
  });
});

describe("módulo desligado", () => {
  it("a base de conhecimento não é oferecida, não vale e não cabe no teto", () => {
    env.KNOWLEDGE_ENABLED = false;
    const asked = { ...none, sets: ["conhecimento", "organizacao"] };

    expect(availableSets()).toEqual(["clientes", "atendimento", "organizacao"]);
    expect(withinCeiling(asked, open)).toBe(false);
    expect(effectiveAccess(asked, open, ALL).sets).toEqual(["basico", "organizacao"]);
  });

  it("ligado, só entra na conexão que o marcou", () => {
    expect(availableSets()).toContain("conhecimento");
    expect(effectiveAccess(none, open, ALL).sets).toEqual(["basico"]);
    expect(effectiveAccess({ ...none, sets: ["conhecimento"] }, open, ALL).sets).toEqual([
      "basico",
      "conhecimento",
    ]);
  });
});
