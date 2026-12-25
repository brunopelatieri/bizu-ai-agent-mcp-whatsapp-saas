import type { KnowledgeChunkMeta } from "@/db/schema/knowledge";
import type { ExtractedDocument } from "@/lib/knowledge/extract";

/**
 * Divide o texto em trechos (`spec-conhecimento.md`, passo 5): por parágrafo, linha, frase e palavra,
 * com 1.600 caracteres por trecho e 200 de sobreposição. CSV repete o cabeçalho; JSON vai por elemento
 * de primeiro nível. Escrito do zero (AG0).
 */

export const CHUNK_SIZE = 1_600;
export const CHUNK_OVERLAP = 200;
/** Pedaço máximo antes de juntar: cabe com a sobreposição e com a quebra entre páginas. */
const ATOM_SIZE = CHUNK_SIZE - CHUNK_OVERLAP - 2;

export type Chunk = { content: string; meta: KnowledgeChunkMeta };

/** Do corte mais natural ao menos natural. Cada um fica no fim do pedaço que termina. */
const SEPARATORS = [/\n{2,}/g, /\n/g, /[.!?;:]\s+/g, /\s+/g];

const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;

function hardSplit(text: string, limit: number) {
  const pieces: string[] = [];

  for (let start = 0; start < text.length; ) {
    let end = Math.min(start + limit, text.length);
    // Não parte um caractere de dois códigos.
    if (end < text.length && isHighSurrogate(text.charCodeAt(end - 1))) end -= 1;
    pieces.push(text.slice(start, end));
    start = end;
  }

  return pieces;
}

/** Pedaços de até `limit` que, juntos, são o texto. */
function split(text: string, limit: number, level = 0): string[] {
  if (text.length <= limit) return [text];
  const separator = SEPARATORS[level];
  if (!separator) return hardSplit(text, limit);

  const pieces: string[] = [];
  let start = 0;
  for (const match of text.matchAll(separator)) {
    const end = match.index + match[0].length;
    pieces.push(text.slice(start, end));
    start = end;
  }
  if (start < text.length) pieces.push(text.slice(start));

  return pieces.flatMap((piece) => split(piece, limit, level + 1));
}

/** O fim do trecho que se repete no começo do seguinte, a partir de uma palavra inteira. */
function tailOf(text: string) {
  const tail = text.slice(-CHUNK_OVERLAP);
  if (text.length <= CHUNK_OVERLAP) return tail;
  const space = tail.search(/\s/);
  if (space >= 0 && space < tail.length - 1) return tail.slice(space + 1);

  return isLowSurrogate(tail.charCodeAt(0)) ? tail.slice(1) : tail;
}

type Atom = { text: string; page?: number };

/** Junta os pedaços até o tamanho do trecho, repetindo o fim do anterior. */
function merge(atoms: Atom[]): Chunk[] {
  const chunks: Chunk[] = [];
  let tail = "";
  let body = "";
  let page: number | undefined;

  const flush = () => {
    const raw = tail + body;
    if (body.trim()) {
      chunks.push({
        content: raw.trim(),
        meta: { position: chunks.length, ...(page !== undefined && { page }) },
      });
      tail = tailOf(raw);
    }
    body = "";
  };

  for (const atom of atoms) {
    if (body && tail.length + body.length + atom.text.length > CHUNK_SIZE) flush();
    if (!body.trim()) page = atom.page;
    body += atom.text;
  }
  flush();

  return chunks;
}

const chunkText = (text: string) => merge(split(text, ATOM_SIZE).map((piece) => ({ text: piece })));

function chunkPages(pages: string[]) {
  return merge(
    pages.flatMap((text, index) => {
      const pieces = split(text, ATOM_SIZE);
      return pieces.map((piece, at) => ({
        text: at === pieces.length - 1 ? `${piece}\n\n` : piece,
        page: index + 1,
      }));
    }),
  );
}

/** Registros de um CSV como estão no arquivo: a quebra de linha dentro de aspas não separa. */
function csvRecords(text: string) {
  const records: string[] = [];
  let start = 0;
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '"') quoted = !quoted;
    else if (char === "\n" && !quoted) {
      records.push(text.slice(start, index));
      start = index + 1;
    }
  }
  records.push(text.slice(start));

  // Aspas que não fecham juntariam o arquivo inteiro: vale a linha.
  return (quoted ? text.split("\n") : records).filter((record) => record.trim() !== "");
}

function chunkCsv(text: string): Chunk[] {
  const [header, ...rows] = csvRecords(text);
  // Cabeçalho que ocupa meio trecho não se repete.
  if (header === undefined || rows.length === 0 || header.length > CHUNK_SIZE / 2) {
    return chunkText(text);
  }

  const chunks: Chunk[] = [];
  let group: string[] = [];
  let size = header.length;
  let first = 1;

  const push = (lines: string[], row: number) => {
    chunks.push({
      content: [header, ...lines].join("\n"),
      meta: { position: chunks.length, row },
    });
  };
  const flush = () => {
    if (group.length > 0) push(group, first);
    group = [];
    size = header.length;
  };

  for (const [index, line] of rows.entries()) {
    const room = CHUNK_SIZE - header.length - 1;

    if (line.length > room) {
      flush();
      for (const piece of split(line, room)) {
        if (piece.trim()) push([piece.trim()], index + 1);
      }
      continue;
    }
    if (size + 1 + line.length > CHUNK_SIZE) flush();
    if (group.length === 0) first = index + 1;
    group.push(line);
    size += 1 + line.length;
  }
  flush();

  return chunks;
}

/** Um texto por elemento de primeiro nível. `null`: não é JSON que dê para percorrer. */
function jsonUnits(text: string): string[] | null {
  try {
    const value: unknown = JSON.parse(text);
    if (Array.isArray(value)) return value.map((item) => JSON.stringify(item));
    if (value && typeof value === "object") {
      return Object.entries(value).map(
        ([key, item]) => `${JSON.stringify(key)}: ${JSON.stringify(item)}`,
      );
    }
    return null;
  } catch {
    // Inválido, ou aninhado demais para ser reescrito.
    return null;
  }
}

function chunkJson(text: string): Chunk[] {
  const units = jsonUnits(text);
  if (!units) return chunkText(text);

  const contents: string[] = [];
  let group = "";

  for (const unit of units) {
    if (group && group.length + 1 + unit.length > CHUNK_SIZE) {
      contents.push(group);
      group = "";
    }
    if (unit.length > CHUNK_SIZE) {
      contents.push(...chunkText(unit).map((chunk) => chunk.content));
      continue;
    }
    group = group ? `${group}\n${unit}` : unit;
  }
  if (group) contents.push(group);

  return contents.map((content, position) => ({ content, meta: { position } }));
}

export function chunkDocument({ format, pages }: ExtractedDocument): Chunk[] {
  if (format === "pdf") return chunkPages(pages);

  const text = pages.join("\n\n");
  if (format === "csv") return chunkCsv(text);
  if (format === "json") return chunkJson(text);

  return chunkText(text);
}
