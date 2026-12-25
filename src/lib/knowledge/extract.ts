import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { PDF_WORKER } from "@/lib/knowledge/extract-worker";

/**
 * Do arquivo ao texto (`spec-conhecimento.md`, "Fontes e ingestão"). PDF **nunca** é lido na thread
 * principal: com `JOBS_MODE=inline` ela é o servidor web, e um PDF malformado pararia o atendimento de
 * todas as organizações.
 */

export type ExtractFormat = "text" | "csv" | "json" | "pdf";

/** `pages`: uma por página no PDF; o texto inteiro nos demais. */
export type ExtractedDocument = { format: ExtractFormat; pages: string[] };

export type ExtractLimits = {
  /** Texto extraído (`KNOWLEDGE_MAX_DOC_CHARS`). */
  maxChars: number;
  /** Prazo do worker do PDF. */
  timeoutMs: number;
  /** Quanto o processo pode crescer enquanto o PDF é lido. */
  memoryMb: number;
};

export type ExtractErrorCode = "NO_TEXT" | "TOO_LONG" | "UNSUPPORTED" | "EXTRACT_FAILED";

/** Falha definitiva: repetir o mesmo arquivo dá o mesmo resultado. A mensagem nunca leva conteúdo. */
export class ExtractError extends Error {
  constructor(readonly code: ExtractErrorCode) {
    super(code);
    this.name = "ExtractError";
  }
}

const TEXT_FORMATS: Record<string, ExtractFormat> = {
  "text/plain": "text",
  "text/csv": "csv",
  "application/json": "json",
};

/**
 * Tira o que o Postgres recusa (NUL, metade de um par) e o que só atrapalha a busca. No CSV e no JSON
 * os espaços ficam: a tabulação pode ser o separador das colunas.
 */
export function normalizeText(text: string, format: ExtractFormat = "text") {
  const clean = text
    .replace(/\p{Surrogate}/gu, "")
    .replace(/\r\n?/g, "\n")
    .replace(/[^\P{Cc}\n\t]/gu, "");
  if (format === "csv" || format === "json") return clean.trim();

  return clean
    .replace(/[^\S\n]+/g, " ")
    .replace(/ ?\n ?/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function finish(format: ExtractFormat, raw: string[], maxChars: number): ExtractedDocument {
  const pages = raw.map((page) => normalizeText(page, format));
  const chars = pages.reduce((total, page) => total + page.length, 0);
  if (chars > maxChars) throw new ExtractError("TOO_LONG");
  if (chars === 0) throw new ExtractError("NO_TEXT");

  return { format, pages };
}

function decode(bytes: Uint8Array, maxChars: number) {
  // Um caractere ocupa até 4 bytes: acima disto nem vale decodificar.
  if (bytes.byteLength > maxChars * 4) throw new ExtractError("TOO_LONG");

  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ExtractError("UNSUPPORTED");
  }
}

/** O crescimento do processo (RSS) é o que denuncia a bomba de descompressão; ele é medido aqui. */
const WATCH_MS = 25;

function readPdf(bytes: Uint8Array, { maxChars, timeoutMs, memoryMb }: ExtractLimits) {
  return new Promise<string[]>((resolve, reject) => {
    const copy = new Uint8Array(bytes);
    const before = process.memoryUsage.rss();
    const worker = new Worker(PDF_WORKER, {
      eval: true,
      workerData: {
        library: pathToFileURL(createRequire(import.meta.url).resolve("unpdf")).href,
        bytes: copy,
        maxChars,
      },
      transferList: [copy.buffer],
      resourceLimits: { maxOldGenerationSizeMb: 256 },
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();

    let settled = false;
    // Só responde depois que o worker morreu: a próxima extração mede o processo já sem ele.
    const settle = (answer: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      void worker.terminate().then(answer, answer);
    };
    const fail = (code: ExtractErrorCode) => settle(() => reject(new ExtractError(code)));
    const timer = setTimeout(() => fail("EXTRACT_FAILED"), timeoutMs);
    // `resourceLimits` não alcança o que a descompressão aloca (KB0): quem limita é este vigia.
    const watchdog = setInterval(() => {
      if (process.memoryUsage.rss() - before > memoryMb * 1024 * 1024) fail("EXTRACT_FAILED");
    }, WATCH_MS);

    worker.on("message", (message: { pages?: string[]; error?: ExtractErrorCode }) => {
      const { pages, error } = message;
      if (pages) settle(() => resolve(pages));
      else fail(error ?? "EXTRACT_FAILED");
    });
    worker.on("error", () => fail("EXTRACT_FAILED"));
    worker.on("exit", () => fail("EXTRACT_FAILED"));
  });
}

/** Uma extração de PDF por vez em cada processo: o RSS que o vigia mede é do processo inteiro. */
let queue: Promise<unknown> = Promise.resolve();

function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => {});
  return next;
}

export async function extractDocument(
  { bytes, mimeType }: { bytes: Uint8Array; mimeType: string },
  limits: ExtractLimits,
): Promise<ExtractedDocument> {
  if (mimeType === "application/pdf") {
    return finish("pdf", await oneAtATime(() => readPdf(bytes, limits)), limits.maxChars);
  }

  const format = TEXT_FORMATS[mimeType];
  if (!format) throw new ExtractError("UNSUPPORTED");

  return finish(format, [decode(bytes, limits.maxChars)], limits.maxChars);
}
