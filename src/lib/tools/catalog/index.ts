import { BASICO } from "@/lib/tools/catalog/basico";
import { buildCatalog } from "@/lib/tools/define-tool";

/** Todas as ferramentas, na ordem em que os modelos as leem. Conjunto novo: uma linha. */
export const TOOLS = buildCatalog(BASICO);
