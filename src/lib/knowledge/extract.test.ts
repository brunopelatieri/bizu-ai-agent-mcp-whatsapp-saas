import zlib from "node:zlib";
import { describe, expect, it } from "vitest";
import { type ExtractLimits, extractDocument, normalizeText } from "@/lib/knowledge/extract";

/** PDF mínimo escrito à mão (objetos + xref), como no inventário KB0. Só texto de mentira. */
function pdf(
  content: Buffer | string,
  {
    filter = "",
    kids = "[3 0 R]",
    extra = [],
    trailer = "",
  }: { filter?: string; kids?: string; extra?: string[]; trailer?: string } = {},
) {
  const stream = Buffer.from(content);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids ${kids} /Count 1 >>`,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    Buffer.concat([
      Buffer.from(`<< /Length ${stream.length}${filter} >>\nstream\n`),
      stream,
      Buffer.from("\nendstream"),
    ]),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    ...extra,
  ];
  const parts = [Buffer.from("%PDF-1.7\n")];
  const offsets: number[] = [];
  let position = parts[0]?.length ?? 0;

  for (const [index, object] of objects.entries()) {
    offsets.push(position);
    const body = Buffer.concat([
      Buffer.from(`${index + 1} 0 obj\n`),
      Buffer.from(object),
      Buffer.from("\nendobj\n"),
    ]);
    parts.push(body);
    position += body.length;
  }

  const entries = offsets.map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`);
  parts.push(
    Buffer.from(
      `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${entries.join("")}` +
        `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer}>>\nstartxref\n${position}\n%%EOF\n`,
    ),
  );

  return new Uint8Array(Buffer.concat(parts));
}

const words = (value: string) => `BT /F1 12 Tf 50 700 Td (${value}) Tj ET`;

/** `megabytes` de um padrão repetido, comprimidos: um arquivo pequeno que pede muito para abrir. */
const bomb = (pattern: string, megabytes: number) =>
  zlib.deflateSync(Buffer.alloc(megabytes * 1024 * 1024, pattern), { level: 9 });

const LIMITS: ExtractLimits = { maxChars: 500_000, timeoutMs: 30_000, memoryMb: 512 };

const extract = (bytes: Uint8Array, mimeType = "application/pdf", limits: Partial<ExtractLimits> = {}) =>
  extractDocument({ bytes, mimeType }, { ...LIMITS, ...limits });

const bytesOf = (value: string) => new TextEncoder().encode(value);

async function refused(promise: Promise<unknown>, code: string) {
  await expect(promise).rejects.toMatchObject({ code });
}

describe("extractDocument: texto", () => {
  it.each([
    ["text/plain", "text"],
    ["text/csv", "csv"],
    ["application/json", "json"],
  ])("%s é decodificado como %s", async (mimeType, format) => {
    expect(await extract(bytesOf("\uFEFFolá mundo"), mimeType)).toEqual({
      format,
      pages: ["olá mundo"],
    });
  });

  it("recusa bytes que não são UTF-8, tipo desconhecido e documento sem texto", async () => {
    await refused(extract(new Uint8Array([0xc3, 0x28]), "text/plain"), "UNSUPPORTED");
    await refused(extract(bytesOf("x"), "image/png"), "UNSUPPORTED");
    await refused(extract(bytesOf(" \n\t "), "text/plain"), "NO_TEXT");
  });

  it("recusa texto maior que o teto", async () => {
    await refused(extract(bytesOf("a".repeat(101)), "text/plain", { maxChars: 100 }), "TOO_LONG");
    await refused(extract(bytesOf("a".repeat(1000)), "text/plain", { maxChars: 100 }), "TOO_LONG");
  });

  it("normaliza espaços, quebras e caracteres de controle", () => {
    expect(normalizeText("a\r\nb\rc\u0000d\u0007 \t e\n\n\n\nf \n")).toBe("a\nb\ncd e\n\nf");
    expect(normalizeText("x\uD800y 🙂")).toBe("xy 🙂");
  });
});

describe("extractDocument: PDF", () => {
  it("lê o texto, página por página", async () => {
    expect(await extract(pdf(words("Trocas em 30 dias")))).toEqual({
      format: "pdf",
      pages: ["Trocas em 30 dias"],
    });
  });

  it("PDF sem texto é NO_TEXT", async () => {
    await refused(extract(pdf("0.5 g 50 50 400 400 re f")), "NO_TEXT");
  });

  it("PDF com texto acima do teto é TOO_LONG", async () => {
    // O pdf.js só devolve o que cabe na página: cerca de 90 caracteres aqui.
    await refused(extract(pdf(words("a".repeat(500))), "application/pdf", { maxChars: 20 }), "TOO_LONG");
  });

  it("PDF com senha é UNSUPPORTED", async () => {
    const empty = `<${"00".repeat(32)}>`;
    const file = pdf(words("x"), {
      extra: [`<< /Filter /Standard /V 1 /R 2 /O ${empty} /U ${empty} /P -4 >>`],
      trailer: "/Encrypt 6 0 R /ID [<00112233445566778899aabbccddeeff> <00112233445566778899aabbccddeeff>] ",
    });

    await refused(extract(file), "UNSUPPORTED");
  });

  it.each([
    ["vazio", new Uint8Array(0)],
    ["que não é PDF", bytesOf("isto é só um texto\n")],
    ["de lixo", new Uint8Array(Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.alloc(200_000, 171)]))],
    ["truncado", pdf(words("conteúdo que se perde ".repeat(50))).subarray(0, 200)],
    ["com ciclo na árvore de páginas", pdf("BT ET", { kids: "[2 0 R]" })],
  ])("arquivo %s falha sem travar", async (_name, bytes) => {
    const error = await extract(bytes).then(
      () => null,
      (failure: { code?: string }) => failure,
    );

    expect(["EXTRACT_FAILED", "NO_TEXT"]).toContain(error?.code);
  }, 40_000);

  it("bomba de descompressão é encerrada pelo vigia de memória", async () => {
    const file = pdf(bomb(" ", 600), { filter: " /Filter /FlateDecode" });
    expect(file.length).toBeLessThan(2 * 1024 * 1024);

    await refused(extract(file, "application/pdf", { memoryMb: 128 }), "EXTRACT_FAILED");
  }, 60_000);

  it("extração demorada é encerrada pelo tempo, sem parar a thread que chamou", async () => {
    const file = pdf(bomb("BT /F1 8 Tf 10 10 Td (abc) Tj ET\n", 40), { filter: " /Filter /FlateDecode" });
    let ticks = 0;
    const timer = setInterval(() => (ticks += 1), 20);
    const start = performance.now();

    await refused(
      extract(file, "application/pdf", { timeoutMs: 500, maxChars: 100_000_000 }),
      "EXTRACT_FAILED",
    );
    clearInterval(timer);

    expect(performance.now() - start).toBeLessThan(10_000);
    expect(ticks).toBeGreaterThan(5);
  }, 40_000);

  it("depois de uma falha a próxima extração roda", async () => {
    const [failed, ok] = await Promise.allSettled([
      extract(bytesOf("não é PDF")),
      extract(pdf(words("segunda"))),
    ]);

    expect(failed.status).toBe("rejected");
    expect(ok).toMatchObject({ status: "fulfilled", value: { pages: ["segunda"] } });
  });
});
