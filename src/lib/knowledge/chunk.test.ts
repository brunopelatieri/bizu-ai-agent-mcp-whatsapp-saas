import { describe, expect, it } from "vitest";
import { CHUNK_OVERLAP, CHUNK_SIZE, chunkDocument } from "@/lib/knowledge/chunk";

const text = (content: string) => chunkDocument({ format: "text", pages: [content] });

/** Parágrafos numerados, de tamanhos variados. */
const paragraphs = (count: number) =>
  Array.from({ length: count }, (_, index) =>
    `Parágrafo ${index}. ${"A devolução pode ser pedida em até 30 dias. ".repeat(1 + (index % 5))}`.trim(),
  );

/** O maior começo de `next` que é fim de `previous`. */
function overlapOf(previous: string, next: string) {
  for (let size = Math.min(previous.length, next.length); size > 0; size -= 1) {
    if (previous.endsWith(next.slice(0, size))) return size;
  }
  return 0;
}

describe("chunkDocument", () => {
  it("texto curto vira um trecho só, igual", () => {
    expect(text("Trocas em até 30 dias.")).toEqual([
      { content: "Trocas em até 30 dias.", meta: { position: 0 } },
    ]);
  });

  it("texto vazio não vira trecho", () => {
    expect(text("")).toEqual([]);
    expect(text("  \n\n ")).toEqual([]);
  });

  it("nenhum trecho passa de 1600, e o seguinte repete até 200 do anterior", () => {
    const source = paragraphs(80).join("\n\n");
    const chunks = text(source);

    expect(CHUNK_SIZE).toBe(1600);
    expect(CHUNK_OVERLAP).toBe(200);
    expect(chunks.length).toBeGreaterThan(5);
    expect(chunks.map((chunk) => chunk.meta.position)).toEqual(chunks.map((_, index) => index));

    for (const [index, chunk] of chunks.entries()) {
      expect(chunk.content.length).toBeLessThanOrEqual(CHUNK_SIZE);
      if (index === 0) continue;
      const shared = overlapOf(chunks[index - 1]?.content ?? "", chunk.content);
      expect(shared).toBeGreaterThan(0);
      expect(shared).toBeLessThanOrEqual(CHUNK_OVERLAP + 2);
    }
  });

  it("nada do texto se perde", () => {
    const source = paragraphs(60);
    const chunks = text(source.join("\n\n")).map((chunk) => chunk.content);

    for (const paragraph of source) {
      expect(chunks.some((content) => content.includes(paragraph))).toBe(true);
    }
  });

  it("uma palavra sem fim é cortada, sem partir um caractere de dois códigos", () => {
    const chunks = text("🙂".repeat(3000));

    expect(chunks.length).toBeGreaterThan(3);
    for (const { content } of chunks) {
      expect(content.length).toBeLessThanOrEqual(CHUNK_SIZE);
      expect(content).not.toMatch(/\p{Surrogate}/u);
    }
  });

  it("texto enorme e hostil é dividido sem travar", () => {
    const start = performance.now();
    for (const source of [". ".repeat(200_000), "a ".repeat(200_000), "\n".repeat(400_000) + "x"]) {
      text(source);
    }

    expect(performance.now() - start).toBeLessThan(5_000);
  });

  it("PDF: cada trecho sabe a página em que começa", () => {
    const pages = [paragraphs(20).join("\n\n"), paragraphs(20).join("\n\n"), "Última página."];
    const chunks = chunkDocument({ format: "pdf", pages });

    expect(chunks[0]?.meta.page).toBe(1);
    expect(chunks.at(-1)?.content).toContain("Última página.");
    const seen = chunks.map((chunk) => chunk.meta.page ?? 0);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
    expect(new Set(seen)).toContain(2);
  });

  it("CSV: o cabeçalho se repete, e o trecho sabe a primeira linha dele", () => {
    const rows = Array.from({ length: 100 }, (_, index) => `produto ${index};"${"x".repeat(60)}"`);
    const chunks = chunkDocument({ format: "csv", pages: [["nome;descrição", ...rows].join("\n")] });

    expect(chunks.length).toBeGreaterThan(3);
    let next = 1;
    for (const { content, meta } of chunks) {
      const lines = content.split("\n");
      expect(lines[0]).toBe("nome;descrição");
      expect(content.length).toBeLessThanOrEqual(CHUNK_SIZE);
      expect(meta.row).toBe(next);
      next += lines.length - 1;
    }
    expect(next).toBe(101);
  });

  it("CSV: quebra de linha dentro de aspas não separa o registro", () => {
    const chunks = chunkDocument({ format: "csv", pages: ['a;b\n1;"duas\nlinhas"\n2;c'] });

    expect(chunks).toEqual([
      { content: 'a;b\n1;"duas\nlinhas"\n2;c', meta: { position: 0, row: 1 } },
    ]);
  });

  it("CSV: linha maior que o trecho é partida, sempre com o cabeçalho", () => {
    const chunks = chunkDocument({
      format: "csv",
      pages: [`id;texto\n1;${"palavra ".repeat(800)}\n2;fim`],
    });

    expect(chunks.length).toBeGreaterThan(3);
    for (const { content } of chunks) {
      expect(content.startsWith("id;texto\n")).toBe(true);
      expect(content.length).toBeLessThanOrEqual(CHUNK_SIZE);
    }
    expect(chunks.at(-1)?.content).toContain("2;fim");
  });

  it("CSV só com cabeçalho, ou com cabeçalho enorme, ainda vira trecho", () => {
    expect(chunkDocument({ format: "csv", pages: ["a;b;c"] })).toHaveLength(1);
    const wide = chunkDocument({ format: "csv", pages: [`${"coluna;".repeat(400)}\n1;2`] });
    for (const { content } of wide) expect(content.length).toBeLessThanOrEqual(CHUNK_SIZE);
    expect(wide.at(-1)?.content).toContain("1;2");
  });

  it("JSON: por elemento de primeiro nível, sem partir os que cabem", () => {
    const items = Array.from({ length: 40 }, (_, index) => ({ id: index, texto: "y".repeat(100) }));
    const chunks = chunkDocument({ format: "json", pages: [JSON.stringify(items, null, 2)] });

    expect(chunks.length).toBeGreaterThan(2);
    const found = chunks.flatMap((chunk) => chunk.content.split("\n").map((line) => JSON.parse(line)));
    expect(found).toEqual(items);
  });

  it("JSON: objeto vira uma entrada por chave, e texto inválido é tratado como texto", () => {
    expect(chunkDocument({ format: "json", pages: ['{"a":1,"b":{"c":2}}'] })[0]?.content).toBe(
      '"a": 1\n"b": {"c":2}',
    );
    expect(chunkDocument({ format: "json", pages: ["{quebrado"] })[0]?.content).toBe("{quebrado");
  });

  it("JSON muito aninhado não estoura a pilha", () => {
    const deep = `${"[".repeat(100_000)}${"]".repeat(100_000)}`;

    expect(() => chunkDocument({ format: "json", pages: [deep] })).not.toThrow();
  });
});
