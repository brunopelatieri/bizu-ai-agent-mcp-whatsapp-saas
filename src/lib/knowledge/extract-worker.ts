/**
 * O código que roda no worker thread da extração de PDF. É um texto, e não um arquivo à parte: assim o
 * build do servidor, o `tsx` e o Vitest o executam do mesmo jeito. Roda como CommonJS (`eval`).
 *
 * Recebe `{ library, bytes, maxChars }` e responde `{ pages }` ou `{ error }`. Nada do documento sai
 * por log: o erro vira um código, e o pdf.js roda mudo.
 */
export const PDF_WORKER = `
const { parentPort, workerData } = require("node:worker_threads");

(async () => {
  const { getDocumentProxy } = await import(workerData.library);
  const pdf = await getDocumentProxy(workerData.bytes, { verbosity: 0 });
  const pages = [];
  let chars = 0;

  for (let number = 1; number <= pdf.numPages; number += 1) {
    const page = await pdf.getPage(number);
    const content = await page.getTextContent();
    let text = "";
    for (const item of content.items) {
      if (typeof item.str === "string") text += item.hasEOL ? item.str + "\\n" : item.str;
    }
    chars += text.length;
    // Folga de 2x: a normalização encolhe o texto, e quem chamou confere o teto de novo.
    if (chars > workerData.maxChars * 2) return parentPort.postMessage({ error: "TOO_LONG" });
    pages.push(text);
    page.cleanup();
  }

  parentPort.postMessage({ pages });
})().catch((error) => {
  parentPort.postMessage({
    error: error && error.name === "PasswordException" ? "UNSUPPORTED" : "EXTRACT_FAILED",
  });
});
`;
