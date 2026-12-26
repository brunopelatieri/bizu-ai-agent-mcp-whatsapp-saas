import { describe, expect, it } from "vitest";
import { storable } from "@/lib/agents/run-content";
import { RunTree } from "@/lib/agents/tree";

describe("o texto que o registro guarda", () => {
  it("sai mascarado e sem o que o Postgres recusa", () => {
    const text = storable("CPF 529.982.247-25\u0000 e cartão 4111 1111 1111 1111 \ud83d");

    expect(text).not.toMatch(/529\.982|4111 1111/);
    expect(text.includes("\u0000")).toBe(false);
    expect(text).toContain("\ufffd");
    expect(storable("Bom dia 🙂")).toBe("Bom dia 🙂");
  });

  it("corta depois de mascarar, sem partir caractere", () => {
    expect(storable("a".repeat(20), 10)).toBe(`${"a".repeat(9)}…`);
    expect(storable(`${"a".repeat(8)}🙂🙂`, 10)).toBe(`${"a".repeat(8)}\ufffd…`);
    // O número cortado ao meio não seria reconhecido.
    expect(storable("1234567890 529.982.247-25", 18)).not.toContain("529");
  });
});

describe("árvore", () => {
  const tree = (budgetMicroUsd: bigint | null, timeoutS = 60) =>
    new RunTree("raiz", { timeoutS, budgetMicroUsd });

  it("a primeira causa vale, e o sinal não leva motivo", () => {
    const one = tree(100n);
    one.stop("AGENT_ACCESS_LOST");
    one.stop("AGENT_STOPPED");

    expect(one.cause).toBe("AGENT_ACCESS_LOST");
    expect(one.signal.aborted).toBe(true);
    expect(String(one.signal.reason)).not.toContain("AGENT_");
  });

  it("o total de cada execução substitui o anterior, e a árvore soma as execuções", () => {
    const one = tree(100n);
    one.report("raiz", 30n);
    one.report("raiz", 50n);
    one.report("filha", 20n);

    expect(one.spentMicroUsd).toBe(70n);
    expect(one.remainingMicroUsd).toBe(30n);
    expect(one.exhausted).toBeNull();
    one.report("filha", 90n);
    expect(one.remainingMicroUsd).toBe(0n);
    expect(one.exhausted).toBe("AGENT_BUDGET_REACHED");
  });

  it("com a chave da organização não há teto em dinheiro; o tempo vale sempre", () => {
    const own = tree(null);
    own.report("raiz", 10_000_000n);
    expect([own.remainingMicroUsd, own.exhausted]).toEqual([null, null]);
    expect(tree(null, 0).exhausted).toBe("AGENT_TIMEOUT");
  });
});
