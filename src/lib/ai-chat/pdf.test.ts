import { describe, expect, it } from "vitest";
import { countPdfPages } from "@/lib/ai-chat/pdf";

const broken = new TextEncoder().encode("%PDF-1.7\nnada");

describe("fila da contagem de páginas", () => {
  it("uma pessoa não passa de 4 ao mesmo tempo, e a fila não trava as outras", async () => {
    const mine = Array.from({ length: 5 }, () => countPdfPages(broken, "uma"));
    const theirs = countPdfPages(broken, "outra");

    await expect(mine[4]).rejects.toMatchObject({ status: 429, code: "AI_RATE_LIMITED" });
    await expect(Promise.all([...mine.slice(0, 4), theirs])).resolves.toEqual([null, null, null, null, null]);
    // Esvaziada, a fila aceita de novo.
    await expect(countPdfPages(broken, "uma")).resolves.toBeNull();
  }, 60_000);
});
