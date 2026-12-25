import { type KnowledgePiiFlag, knowledgePiiFlags } from "@/db/schema/knowledge";
import { findPersonalData, PATTERN_INPUT_LIMIT } from "@/lib/privacy/patterns";

/** Maior que o maior padrão: o dado que cai na divisa aparece inteiro em uma das duas janelas. */
const WINDOW_OVERLAP = 1_000;

/**
 * Sinais de dado pessoal de um documento. `findPersonalData` só olha até o teto dela, e o documento pode
 * ter cinco vezes isso: aqui ele é varrido em janelas, inteiro. É um aviso, **não** uma garantia.
 */
export function scanPersonalData(text: string): KnowledgePiiFlag[] {
  const found = new Set<KnowledgePiiFlag>();

  for (let start = 0; start < text.length; start += PATTERN_INPUT_LIMIT - WINDOW_OVERLAP) {
    for (const { kind } of findPersonalData(text.slice(start, start + PATTERN_INPUT_LIMIT))) {
      found.add(kind);
    }
  }

  return knowledgePiiFlags.filter((flag) => found.has(flag));
}
