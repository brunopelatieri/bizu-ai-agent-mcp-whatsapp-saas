import { asc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/rls";
import { agent, agentTenantSetting, agentUsageMonth, agentVersion } from "@/db/schema";

/**
 * Ciclo de vida dos dados dos agentes (`spec-seguranca.md`, "LGPD"). É do núcleo: lê as tabelas
 * direto, sem importar `src/lib/agents/` nem depender de `AGENTS_ENABLED`, porque o dado continua
 * no banco com o módulo desligado ou apagado.
 */

/**
 * Agentes, versões e configuração de uma organização, para a exportação do proprietário.
 * `null`: a organização nunca usou o módulo. Chame dentro de `withTenant`.
 */
export async function agentsForExport(tx: Tx, tenantId: string) {
  const [settings] = await tx
    .select({
      enabled: agentTenantSetting.enabled,
      toolSets: agentTenantSetting.toolSets,
      writeEnabled: agentTenantSetting.writeEnabled,
      deleteEnabled: agentTenantSetting.deleteEnabled,
      personalDataEnabled: agentTenantSetting.personalDataEnabled,
      automationEnabled: agentTenantSetting.automationEnabled,
      autoReplyEnabled: agentTenantSetting.autoReplyEnabled,
      monthlyBudgetMicroUsd: agentTenantSetting.monthlyBudgetMicroUsd,
      termsVersion: agentTenantSetting.termsVersion,
      termsAcceptedAt: agentTenantSetting.termsAcceptedAt,
    })
    .from(agentTenantSetting)
    .where(eq(agentTenantSetting.tenantId, tenantId));
  // O filtro é explícito: a política também deixa ver modelos da plataforma.
  const agents = await tx
    .select()
    .from(agent)
    .where(eq(agent.tenantId, tenantId))
    .orderBy(asc(agent.createdAt));

  if (!settings && agents.length === 0) return null;

  const versions = await tx
    .select()
    .from(agentVersion)
    .where(eq(agentVersion.tenantId, tenantId))
    .orderBy(asc(agentVersion.number));

  return {
    configuracao: settings ?? null,
    agentes: agents.map((row) => ({
      id: row.id,
      slug: row.slug,
      nome: row.name,
      descricao: row.description,
      situacao: row.status,
      criadoEm: row.createdAt,
      rascunho: row.draft,
      versoes: versions
        .filter(({ agentId }) => agentId === row.id)
        .map(({ number, definition, changeNote, publishedAt }) => ({
          number,
          definition,
          changeNote,
          publishedAt,
        })),
    })),
  };
}

/**
 * Pessoa anonimizada: a linha de `user` fica, então o `set null` das chaves não dispara. Chame em
 * escopo de plataforma (as linhas são de várias organizações).
 */
export async function detachUserFromAgents(tx: Tx, userId: string) {
  const unsetIf = (column: typeof agent.createdBy) => sql`nullif(${column}, ${userId}::uuid)`;

  await tx
    .update(agent)
    .set({
      createdBy: unsetIf(agent.createdBy),
      draftUpdatedBy: unsetIf(agent.draftUpdatedBy),
      autonomyUpdatedBy: unsetIf(agent.autonomyUpdatedBy),
      // Soltar o nome não é editar o agente.
      updatedAt: sql`${agent.updatedAt}`,
    })
    .where(
      sql`${userId}::uuid in (${agent.createdBy}, ${agent.draftUpdatedBy}, ${agent.autonomyUpdatedBy})`,
    );
  // O trigger da versão imutável só aceita esta mudança.
  await tx.update(agentVersion).set({ publishedBy: null }).where(eq(agentVersion.publishedBy, userId));
  await tx
    .update(agentTenantSetting)
    .set({ updatedBy: null })
    .where(eq(agentTenantSetting.updatedBy, userId));
  await tx
    .update(agentTenantSetting)
    .set({ termsAcceptedBy: null })
    .where(eq(agentTenantSetting.termsAcceptedBy, userId));
}

/** Organização excluída: a linha dela fica anonimizada, então o `cascade` não faria isso. */
export async function purgeTenantAgents(tx: Tx, tenantId: string) {
  // As versões saem pelo `cascade` do agente.
  await tx.delete(agent).where(eq(agent.tenantId, tenantId));
  await tx.delete(agentTenantSetting).where(eq(agentTenantSetting.tenantId, tenantId));
  await tx.delete(agentUsageMonth).where(eq(agentUsageMonth.tenantId, tenantId));
}
