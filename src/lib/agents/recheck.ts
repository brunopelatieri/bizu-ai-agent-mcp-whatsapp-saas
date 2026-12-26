import { and, eq, gt, sql } from "drizzle-orm";
import { logError } from "@/api/log";
import { getDb } from "@/db";
import { session, user } from "@/db/schema";
import { agentError } from "@/lib/agents/errors";
import { accessOf, toolsFor } from "@/lib/agents/principal";
import { runCancelled } from "@/lib/agents/run-store";
import { platformAgentsEnabled, readAgentSettings } from "@/lib/agents/settings-store";
import type { RunTree } from "@/lib/agents/tree";
import { agentSpendThisMonth } from "@/lib/ai/usage-store";
import { type Permission, permissionsOf } from "@/lib/auth/permissions";
import { AGENTS_FEATURE } from "@/lib/billing/constants";
import { hasFeature } from "@/lib/billing/features";
import type { AgentDefinition, AgentSettings } from "@/lib/schemas/agent";
import { TenantRuleError } from "@/lib/tenant/errors";
import { findMembership } from "@/lib/tenant/membership";
import { loadRoleCatalog } from "@/lib/tenant/roles";
import type { DefinedTool, ToolAccess } from "@/lib/tools/types";

/**
 * O que autorizou a execução ainda vale? Relido do banco no começo, antes de cada passo e de cada
 * ferramenta, e a cada 2 s: as rotas conferem o que a ferramenta faz, e isto confere o que elas não veem.
 * Tudo aqui **lança** com o código da causa. Não deu para conferir: também lança.
 */

export type RunAuthority = {
  userId: string;
  tenantId: string;
  /** A sessão que abriu a execução: encerrada ou revogada, a execução para. */
  sessionId: string;
  /** A permissão do modo: `agent:manage` no playground, `agent:run` no uso. */
  permission: Permission;
};

/** O que vale agora: de onde sai o alcance das ferramentas. */
export type LiveAuthority = {
  role: string;
  tenantName: string;
  permissions: readonly string[];
  setting: AgentSettings;
};

const isBanned = ({ banned, banExpires }: { banned: boolean; banExpires: Date | null }) =>
  banned && (!banExpires || banExpires > new Date());

export async function readAuthority(authority: RunAuthority): Promise<LiveAuthority> {
  try {
    return await loadAuthority(authority);
  } catch (error) {
    if (error instanceof TenantRuleError) throw error;
    logError("Falha ao conferir o acesso da execução do agente", error);
    throw agentError("AGENT_CHECK_FAILED");
  }
}

async function loadAuthority({ sessionId, userId, tenantId, permission }: RunAuthority) {
  const [platformOn, [alive], member, inPlan, setting] = await Promise.all([
    platformAgentsEnabled(),
    getDb()
      .select({
        twoFactor: user.twoFactorEnabled,
        banned: user.banned,
        banExpires: user.banExpires,
      })
      .from(session)
      .innerJoin(user, eq(user.id, session.userId))
      .where(
        and(
          eq(session.id, sessionId),
          eq(session.userId, userId),
          gt(session.expiresAt, sql`now()`),
        ),
      ),
    findMembership(userId, tenantId),
    hasFeature(tenantId, AGENTS_FEATURE),
    readAgentSettings(tenantId),
  ]);

  if (!platformOn) throw agentError("AGENT_PLATFORM_DISABLED");
  if (!alive || !member || isBanned(alive)) throw agentError("AGENT_ACCESS_LOST");
  // As rotas já recusariam: seguir deixaria o modelo responder com o que leu antes.
  if (member.require2fa && !alive.twoFactor) throw agentError("AGENT_ACCESS_LOST");
  if (member.status !== "active" || member.accessMode === "locked") {
    throw agentError("TENANT_SUSPENDED");
  }
  // Antes da feature: quem deixou de pagar perde as duas, e a causa é esta.
  if (member.accessMode !== "full") throw agentError("TENANT_READ_ONLY");
  if (!inPlan) throw agentError("FEATURE_NOT_IN_PLAN");
  if (!setting.enabled) throw agentError("AGENTS_DISABLED");

  const permissions = permissionsOf(await loadRoleCatalog(tenantId), member.role);
  if (!permissions.includes(permission)) throw agentError("AGENT_ACCESS_LOST");

  return { role: member.role, tenantName: member.name, permissions, setting };
}

/** O teto mensal do owner, só com a chave da plataforma. */
export async function assertMonthlyBudget(tenantId: string, setting: AgentSettings) {
  const ceiling = setting.monthlyBudgetMicroUsd;
  if (ceiling === null) return;

  let spent: bigint;
  try {
    spent = await agentSpendThisMonth(tenantId);
  } catch (error) {
    logError("Falha ao somar o gasto do mês com agentes", error);
    throw agentError("AGENT_CHECK_FAILED");
  }
  if (spent >= BigInt(ceiling)) throw agentError("AGENT_MONTHLY_BUDGET_REACHED");
}

export type RunCheck = {
  runId: string;
  authority: RunAuthority;
  definition: AgentDefinition;
  depth: number;
  /** As ferramentas com que a execução começou. */
  tools: readonly DefinedTool[];
  tree: RunTree;
  platformPays: boolean;
};

/**
 * A conferência inteira. Devolve o acesso de agora, que só pode ser igual ou mais estreito; perder uma
 * ferramenta que a execução tinha a encerra, porque o que ela leu já está no contexto do modelo.
 */
export async function recheckRun(run: RunCheck): Promise<ToolAccess> {
  const { authority, tree } = run;
  if (tree.cause) throw agentError(tree.cause);
  if (tree.exhausted) throw agentError(tree.exhausted);

  const [live, cancelled] = await Promise.all([
    readAuthority(authority),
    runCancelled(authority.tenantId, tree.rootRunId).catch((error: unknown) => {
      logError("Falha ao conferir a parada da execução do agente", error);
      throw agentError("AGENT_CHECK_FAILED");
    }),
  ]);
  if (cancelled) throw agentError("AGENT_STOPPED");
  if (run.platformPays) await assertMonthlyBudget(authority.tenantId, live.setting);

  const access = accessOf(live, run.definition, { depth: run.depth });
  const kept = new Set(toolsFor(access).map((tool) => tool.name));
  if (!run.tools.every((tool) => kept.has(tool.name))) throw agentError("AGENT_ACCESS_LOST");

  return access;
}
