import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { attachmentQueueFull } from "@/lib/ai-chat/errors";
import { AI_ATTACHMENTS_MAX } from "@/lib/schemas/ai-chat";

/**
 * Quantas páginas tem um PDF, para o teto e para o custo de entrada dele. O arquivo vem de quem envia,
 * então **nunca** é aberto na thread principal, que é o servidor web: abre em um worker com prazo,
 * vigia de memória e um por vez, em uma fila curta: uma pessoa não a ocupa inteira. A extração da base de conhecimento faz o mesmo para o texto, mas é
 * outro módulo, que sai do projeto sem levar este.
 */

const TIMEOUT_MS = 5_000;
/** Contagens em espera ou em curso, no processo e por pessoa. */
const QUEUE_MAX = 16;
const QUEUE_PER_PERSON_MAX = AI_ATTACHMENTS_MAX;
/** Quanto o processo pode crescer enquanto o PDF é aberto (bomba de descompressão). */
const MEMORY_BYTES = 256 * 1024 * 1024;
const WATCH_MS = 25;

/** Roda como CommonJS (`eval`): assim build, `tsx` e Vitest o executam do mesmo jeito. */
const COUNT_PAGES = `
const { parentPort, workerData } = require("node:worker_threads");

(async () => {
  const { getDocumentProxy } = await import(workerData.library);
  const pdf = await getDocumentProxy(workerData.bytes, { verbosity: 0, isEvalSupported: false });
  parentPort.postMessage(pdf.numPages);
})().catch(() => parentPort.postMessage(null));
`;

function open(content: Uint8Array) {
  return new Promise<number | null>((resolve) => {
    const bytes = new Uint8Array(content);
    const before = process.memoryUsage.rss();
    const worker = new Worker(COUNT_PAGES, {
      eval: true,
      workerData: {
        library: pathToFileURL(createRequire(import.meta.url).resolve("unpdf")).href,
        bytes,
      },
      transferList: [bytes.buffer],
      resourceLimits: { maxOldGenerationSizeMb: 128 },
      stdout: true,
      stderr: true,
    });
    worker.stdout.resume();
    worker.stderr.resume();

    let settled = false;
    const settle = (pages: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearInterval(watchdog);
      // Só responde depois que o worker morreu: a próxima medição é sem ele.
      void worker.terminate().then(
        () => resolve(pages),
        () => resolve(pages),
      );
    };
    const timer = setTimeout(() => settle(null), TIMEOUT_MS);
    const watchdog = setInterval(() => {
      if (process.memoryUsage.rss() - before > MEMORY_BYTES) settle(null);
    }, WATCH_MS);

    worker.on("message", (pages: unknown) =>
      settle(typeof pages === "number" && Number.isInteger(pages) && pages > 0 ? pages : null),
    );
    worker.on("error", () => settle(null));
    worker.on("exit", () => settle(null));
  });
}

let queue: Promise<unknown> = Promise.resolve();
let waiting = 0;
const waitingOf = new Map<string, number>();

/**
 * `null`: não abre (corrompido, cifrado, grande demais para ler). O motivo não sai daqui. Fila cheia é
 * 429 (`AI_RATE_LIMITED`), antes de gastar qualquer coisa.
 */
export async function countPdfPages(content: Uint8Array, person: string): Promise<number | null> {
  const mine = waitingOf.get(person) ?? 0;
  if (waiting >= QUEUE_MAX || mine >= QUEUE_PER_PERSON_MAX) throw attachmentQueueFull();
  waiting += 1;
  waitingOf.set(person, mine + 1);

  const next = queue.then(
    () => open(content),
    () => open(content),
  );
  queue = next.catch(() => {});

  try {
    return await next;
  } finally {
    waiting -= 1;
    const left = (waitingOf.get(person) ?? 1) - 1;
    if (left > 0) waitingOf.set(person, left);
    else waitingOf.delete(person);
  }
}
