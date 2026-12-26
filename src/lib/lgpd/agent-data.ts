import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { type Tx, withPlatformScope } from "@/db/rls";
import {
  agent,
  agentExample,
  agentRun,
  agentRunStep,
  agentTenantSetting,
  agentUsageMonth,
  agentVersion,
  organization,
} from "@/db/schema";
import { getEnv } from "@/lib/env";

/**
 * Ciclo de vida dos dados dos agentes (`spec-seguranca.md`, "LGPD"). É do núcleo: lê as tabelas
 * direto, sem importar `src/lib/agents/` nem depender de `AGENTS_ENABLED`, porque o dado continua
 * no banco com o módulo desligado ou apagado.
 */

/**
 * Agentes, versões, exemplos e configuração de uma organização, para a exportação do proprietário.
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
  const examples = await tx
    .select()
    .from(agentExample)
    .where(eq(agentExample.tenantId, tenantId))
    .orderBy(asc(agentExample.createdAt), asc(agentExample.id));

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
      exemplos: examples
        .filter(({ agentId }) => agentId === row.id)
        .map((example) => ({
          pedido: example.input,
          respostaIdeal: example.output,
          situacao: example.status,
          origem: example.source,
          criadoEm: example.createdAt,
          aprovadoEm: example.approvedAt,
        })),
    })),
  };
}

/**
 * Pessoa anonimizada: a linha de `user` fica, então o `set null` das chaves não dispara. Chame em
 * escopo de plataforma (as linhas são de várias organizações). O que ela criou fica; o que ela consultou
 * por um agente sai.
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
  // O texto do exemplo é da organização e fica; o nome de quem escreveu e aprovou, não.
  await tx.update(agentExample).set({ createdBy: null }).where(eq(agentExample.createdBy, userId));
  await tx.update(agentExample).set({ approvedBy: null }).where(eq(agentExample.approvedBy, userId));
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

  await clearRunContent(tx, eq(agentRun.userId, userId));
  await tx.update(agentRun).set({ userId: null }).where(eq(agentRun.userId, userId));
}

/** Organização excluída: a linha dela fica anonimizada, então o `cascade` não faria isso. */
export async function purgeTenantAgents(tx: Tx, tenantId: string) {
  // Os passos saem pelo `cascade` da execução; as versões e os exemplos, pelo do agente.
  await tx.delete(agentRun).where(eq(agentRun.tenantId, tenantId));
  await tx.delete(agent).where(eq(agent.tenantId, tenantId));
  await tx.delete(agentTenantSetting).where(eq(agentTenantSetting.tenantId, tenantId));
  await tx.delete(agentUsageMonth).where(eq(agentUsageMonth.tenantId, tenantId));
}

/** Teto de execuções no zip da pessoa, das mais novas para trás: o arquivo é montado em memória. */
const EXPORT_RUN_LIMIT = 2_000;

/**
 * Apaga o conteúdo (entrada, resposta, passos e o que esperava decisão) das execuções que `where` escolhe.
 * O registro fica: quando rodou, com que modelo e quanto custou. `content_pruned_at` também impede a
 * execução em curso de gravar conteúdo depois (`run-store.ts`).
 */
async function clearRunContent(tx: Tx, where: SQL): Promise<number> {
  const rows = await tx
    .update(agentRun)
    .set({ input: null, output: null, state: null, contentPrunedAt: sql`now()` })
    .where(and(where, isNull(agentRun.contentPrunedAt)))
    .returning({ id: agentRun.id });
  if (rows.length === 0) return 0;

  await tx
    .update(agentRunStep)
    .set({ content: null, pendingArgs: null })
    .where(
      and(
        inArray(agentRunStep.runId, tx.select({ id: agentRun.id }).from(agentRun).where(where)),
        or(isNotNull(agentRunStep.content), isNotNull(agentRunStep.pendingArgs)),
      ),
    );

  return rows.length;
}

/**
 * O cliente ou a conversa que a execução recebeu como contexto está saindo, ou perdeu mensagens por
 * retenção: o que a árvore inteira guardou sobre ele sai junto. Na transação de quem apaga.
 *
 * Não alcança a execução que só **cita** a pessoa no texto: essa sai pelo prazo curto
 * (`docs/context/lgpd.md`).
 */
export async function purgeRunContentFor(
  tx: Tx,
  subjectType: "customer" | "conversation",
  subjectIds: readonly string[],
) {
  if (subjectIds.length === 0) return 0;
  // Um parâmetro só: uma lista longa de `in` estoura o limite do Postgres.
  const roots = tx
    .select({ id: agentRun.rootRunId })
    .from(agentRun)
    .where(
      and(
        eq(agentRun.subjectType, subjectType),
        sql`${agentRun.subjectId} = any(${sql.param([...subjectIds])}::uuid[])`,
      ),
    );

  return clearRunContent(tx, inArray(agentRun.rootRunId, roots));
}

/** "Apagar conteúdo agora": a execução e as filhas. Quem pode pedir é a rota que confere. */
export const eraseRunTree = (tx: Tx, tenantId: string, rootRunId: string) =>
  clearRunContent(
    tx,
    and(eq(agentRun.tenantId, tenantId), eq(agentRun.rootRunId, rootRunId)) as SQL,
  );

/** A pessoa saiu da organização: o que ela consultou pelos agentes dali não fica para ninguém ler. */
export async function eraseMemberRunContent(tx: Tx, userId: string, tenantId: string) {
  return clearRunContent(
    tx,
    and(eq(agentRun.userId, userId), eq(agentRun.tenantId, tenantId)) as SQL,
  );
}

/** `execucoes-de-agentes.json`: as execuções da pessoa, com o conteúdo que ainda existe. */
export async function agentRunsForExport(tx: Tx, userId: string, limit = EXPORT_RUN_LIMIT) {
  const rows = await tx
    .select({
      id: agentRun.id,
      organizacao: organization.name,
      agente: agentRun.agentName,
      modo: agentRun.mode,
      situacao: agentRun.status,
      criadaEm: agentRun.createdAt,
      entrada: agentRun.input,
      resposta: agentRun.output,
    })
    .from(agentRun)
    .innerJoin(organization, eq(agentRun.tenantId, organization.id))
    .where(eq(agentRun.userId, userId))
    .orderBy(desc(agentRun.createdAt), desc(agentRun.id))
    .limit(limit + 1);
  const kept = rows.slice(0, limit);
  const steps =
    kept.length === 0
      ? []
      : await tx
          .select({
            runId: agentRunStep.runId,
            tipo: agentRunStep.kind,
            ferramenta: agentRunStep.toolName,
            situacao: agentRunStep.status,
            conteudo: agentRunStep.content,
          })
          .from(agentRunStep)
          .where(
            sql`${agentRunStep.runId} = any(${sql.param(kept.map(({ id }) => id))}::uuid[])`,
          )
          .orderBy(asc(agentRunStep.runId), asc(agentRunStep.seq));
  const byRun = new Map<string, unknown[]>();
  for (const { runId, ...step } of steps) {
    const list = byRun.get(runId) ?? [];
    list.push(step);
    byRun.set(runId, list);
  }

  return {
    execucoes: kept.map(({ id, ...run }) => ({ ...run, passos: byRun.get(id) ?? [] })),
    truncated: rows.length > limit,
  };
}

/**
 * Prazos (A20): o conteúdo sai em `AGENT_RUN_CONTENT_RETENTION_DAYS` e a linha em
 * `AGENT_RUN_RETENTION_DAYS`. Pela idade, e não pelo status: com o módulo desligado ninguém fecharia a
 * execução órfã, e o conteúdo dela ficaria para sempre.
 */
export async function pruneAgentRuns(now = new Date()) {
  const { AGENT_RUN_RETENTION_DAYS, AGENT_RUN_CONTENT_RETENTION_DAYS } = getEnv();
  const olderThan = (days: number) =>
    lt(
      agentRun.createdAt,
      sql`${now.toISOString()}::timestamptz - make_interval(days => ${days})`,
    );

  return withPlatformScope("maintenance: execuções de agentes", async (tx) => {
    // Os passos saem pelo `cascade`.
    const removed = await tx
      .delete(agentRun)
      .where(olderThan(AGENT_RUN_RETENTION_DAYS))
      .returning({ id: agentRun.id });
    const cleared = await clearRunContent(tx, olderThan(AGENT_RUN_CONTENT_RETENTION_DAYS));

    return { removed: removed.length, cleared };
  });
}
