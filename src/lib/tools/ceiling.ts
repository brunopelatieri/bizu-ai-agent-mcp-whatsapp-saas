import { PERSONAL_DATA_SETS, type ToolSet } from "@/lib/tools/sets";

/**
 * O teto de áreas de uma organização, igual em toda origem (MCP, chat, agentes). Cada origem tem o seu
 * teto gravado e diz quais módulos estão ligados: o núcleo não lê o ambiente.
 */
export type SetCeiling = { sets: readonly string[]; personalDataEnabled: boolean };

/** As áreas que dependem de um módulo opcional do servidor. */
export type ModuleSwitches = { conhecimento: boolean };

export const isPersonal = (set: ToolSet) => PERSONAL_DATA_SETS.includes(set);

/** Das áreas da origem, as que este servidor oferece. Módulo desligado some também do teto já gravado. */
export const offeredSets = <T extends ToolSet>(sets: readonly T[], modules: ModuleSwitches): T[] =>
  sets.filter((set) => set !== "conhecimento" || modules.conhecimento);

/** Das oferecidas, as que o teto liga; a de dado pessoal pede também o interruptor. */
export const setsInCeiling = <T extends ToolSet>(offered: readonly T[], ceiling: SetCeiling): T[] =>
  offered.filter(
    (set) => ceiling.sets.includes(set) && (ceiling.personalDataEnabled || !isPersonal(set)),
  );
