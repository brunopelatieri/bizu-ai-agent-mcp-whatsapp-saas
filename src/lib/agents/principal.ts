import type { LiveAuthority } from "@/lib/agents/recheck";
import { agentSets, agentTools, getToolCatalog } from "@/lib/agents/tool-catalog";
import { ownTools } from "@/lib/agents/reach";
import type { ToolPrincipal } from "@/lib/auth/principal";
import type { AgentDefinition } from "@/lib/schemas/agent";
import { setsInCeiling } from "@/lib/tools/ceiling";
import { selectTools } from "@/lib/tools/registry";
import type { DefinedTool, ToolAccess } from "@/lib/tools/types";

/**
 * Em nome de quem o agente age e o que ele alcança (`spec-execucao.md`). O acesso é a interseção de quatro
 * coisas, e nada no pedido libera algo: as permissões da pessoa **agora**, a lista da versão, o teto da
 * organização e o modo. Quem autoriza de verdade continua sendo a rota que a ferramenta chama.
 */

export function accessOf(
  { role, tenantName, permissions, setting }: LiveAuthority,
  definition: AgentDefinition,
  { depth }: { depth: number },
): ToolAccess {
  // Só a raiz grava (A39), e nenhum agente configura (A37).
  const root = depth === 0;

  return {
    role,
    tenantName,
    permissions,
    locks: {
      write: root && setting.writeEnabled,
      configure: false,
      delete: root && setting.deleteEnabled,
    },
    sets: setsInCeiling(agentSets(), {
      sets: setting.toolSets,
      personalDataEnabled: setting.personalDataEnabled,
    }),
    only: ownTools(definition, getToolCatalog()).map((tool) => tool.name),
    audience: definition.audience,
    // Escrita sem clique só existe em gatilho armado (AG7).
    autonomous: [],
  };
}

/** As ferramentas que existem para este acesso. */
export const toolsFor = (access: ToolAccess): DefinedTool[] =>
  selectTools(agentTools(), access, "tenant");

export function principalOf(run: {
  id: string;
  rootRunId: string;
  userId: string;
  tenantId: string;
  agentName: string;
  dryRun: boolean;
  definition: AgentDefinition;
  subject?: { type: string; id: string };
}): ToolPrincipal {
  return {
    via: "agent",
    viaId: run.id,
    // A mesma conta do chat: execução nova não zera limite nenhum.
    budgetKey: `user:${run.userId}:${run.tenantId}`,
    userId: run.userId,
    scope: "tenant",
    tenantId: run.tenantId,
    app: run.agentName,
    ...(run.dryRun && { dryRun: true as const }),
    // Contexto, não autoridade: a rota da base de conhecimento lê daqui o que esta versão pode buscar.
    run: {
      runId: run.id,
      rootRunId: run.rootRunId,
      knowledgeBaseIds: run.definition.knowledgeBaseIds,
      audience: run.definition.audience,
      ...(run.subject && { subject: run.subject }),
    },
  };
}
