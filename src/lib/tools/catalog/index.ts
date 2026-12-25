import { BASICO } from "@/lib/tools/catalog/basico";
import { PLATAFORMA } from "@/lib/tools/catalog/plataforma";
import { buildCatalog } from "@/lib/tools/define-tool";

/** Todas as ferramentas, na ordem em que os modelos as leem. Conjunto novo: uma linha. */
export const TOOLS = buildCatalog(BASICO, PLATAFORMA);
