import { BASICO } from "@/lib/tools/catalog/basico";
import { CONHECIMENTO } from "@/lib/tools/catalog/conhecimento";
import { buildCatalog } from "@/lib/tools/define-tool";

/** Todas as ferramentas, na ordem em que os modelos as leem. Conjunto novo: uma linha. */
export const TOOLS = buildCatalog(BASICO, CONHECIMENTO);
