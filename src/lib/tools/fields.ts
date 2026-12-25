import { z } from "zod";

/**
 * Campos prontos de entrada, curtos porque o schema pesa em toda conexão. O limite que importa ao
 * modelo aparece também na descrição: parte dos provedores ignora `maximum` e `maxLength`.
 */

/** Id vindo de uma listagem. Sem `z.uuid()`: o `pattern` repetido pesa, e quem confere a forma é o despachante. */
export const idField = (description: string) => z.string().length(36).describe(description);

/** Texto livre. Invisíveis e controles saem antes da validação, em `runTool`. */
export const freeText = (description: string, max: number) =>
  z.string().min(1).max(max).describe(`${description} (até ${max} caracteres)`);

const MAX_PAGE = 1000;

export const pageField = () =>
  z.number().int().min(1).max(MAX_PAGE).optional().describe(`Página, de 1 a ${MAX_PAGE}. Padrão 1.`);

export const limitField = (max: number) =>
  z.number().int().min(1).max(max).optional().describe(`Itens por página, de 1 a ${max}.`);

/** Dia, sem hora. */
export const dateField = (description: string) => z.iso.date().describe(description);

/** Momento com fuso. */
export const dateTimeField = (description: string) =>
  z.iso.datetime({ offset: true }).describe(description);

/** O único texto do campo de confirmação: ele se repete em toda ferramenta que confirma. */
export const confirmationField = () =>
  z.string().max(80).optional().describe("Código do resumo (até 80 caracteres). Omita na primeira chamada.");
