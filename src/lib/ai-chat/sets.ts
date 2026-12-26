import type { AiSettingRow } from "@/lib/ai-chat/settings-store";
import { getEnv } from "@/lib/env";
import { AI_TOOL_SETS, type AiToolSet } from "@/lib/schemas/ai-chat";
import { TOOLS } from "@/lib/tools/catalog";
import { PERSONAL_DATA_SETS } from "@/lib/tools/sets";

/** O teto da organização no chat: quais áreas do núcleo de ferramentas o assistente alcança. */

export const isPersonal = (set: AiToolSet) => PERSONAL_DATA_SETS.includes(set);

/** A área de um módulo opcional só existe com ele ligado no servidor. */
const moduleOn = (set: AiToolSet) => set !== "conhecimento" || getEnv().KNOWLEDGE_ENABLED;

/** As que este servidor oferece: com módulo ligado e com alguma ferramenta. */
export const availableSets = () =>
  AI_TOOL_SETS.filter((set) => moduleOn(set) && TOOLS.some((tool) => tool.set === set));

/** As que valem agora na organização, além do `basico`. */
export const allowedSets = ({
  sets,
  personalDataEnabled,
}: Pick<AiSettingRow, "sets" | "personalDataEnabled">) =>
  availableSets().filter(
    (set) => sets.includes(set) && (personalDataEnabled || !isPersonal(set)),
  );
