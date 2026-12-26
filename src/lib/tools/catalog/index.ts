import { ATENDIMENTO } from "@/lib/tools/catalog/atendimento";
import { ATENDIMENTO_ESCRITA } from "@/lib/tools/catalog/atendimento-escrita";
import { BASICO } from "@/lib/tools/catalog/basico";
import { CLIENTES } from "@/lib/tools/catalog/clientes";
import { CLIENTES_ESCRITA } from "@/lib/tools/catalog/clientes-escrita";
import { CLIENTES_EXCLUSAO } from "@/lib/tools/catalog/clientes-exclusao";
import { CONHECIMENTO } from "@/lib/tools/catalog/conhecimento";
import { ORGANIZACAO } from "@/lib/tools/catalog/organizacao";
import { PLATAFORMA } from "@/lib/tools/catalog/plataforma";
import { PORTAL } from "@/lib/tools/catalog/portal";
import { buildCatalog } from "@/lib/tools/define-tool";

/** Todas as ferramentas, na ordem em que os modelos as leem. Conjunto novo: uma linha. */
export const TOOLS = buildCatalog(
  BASICO,
  CLIENTES,
  CLIENTES_ESCRITA,
  CLIENTES_EXCLUSAO,
  ATENDIMENTO,
  ATENDIMENTO_ESCRITA,
  ORGANIZACAO,
  CONHECIMENTO,
  PLATAFORMA,
  PORTAL,
);
