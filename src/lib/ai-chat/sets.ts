import type { AiSettingRow } from "@/lib/ai-chat/settings-store";
import { getEnv } from "@/lib/env";
import { AI_TOOL_SETS } from "@/lib/schemas/ai-chat";
import { TOOLS } from "@/lib/tools/catalog";
import { offeredSets, setsInCeiling } from "@/lib/tools/ceiling";

/** O teto da organização no chat. A regra é do núcleo (`src/lib/tools/ceiling.ts`), a mesma do MCP. */

/** As que este servidor oferece: com módulo ligado e com alguma ferramenta. */
export const availableSets = () =>
  offeredSets(AI_TOOL_SETS, { conhecimento: getEnv().KNOWLEDGE_ENABLED }).filter((set) =>
    TOOLS.some((tool) => tool.set === set),
  );

/** As que valem agora na organização, além do `basico`. */
export const allowedSets = (setting: Pick<AiSettingRow, "sets" | "personalDataEnabled">) =>
  setsInCeiling(availableSets(), setting);
