import { and, asc, desc, eq, inArray, like, sql } from "drizzle-orm";
import { isUniqueViolation } from "@/db/errors";
import { type Tx, withTenant } from "@/db/rls";
import {
  agent,
  type AgentRow,
  agentVersion,
  type AgentVersionRow,
  knowledgeBase,
  user,
} from "@/db/schema";
import { changedFields, definitionHash, emptyDefinition } from "@/lib/agents/definition";
import { AGENT_LIMITS } from "@/lib/agents/limits";
import { agentError } from "@/lib/agents/errors";
import { resolveAgentModel } from "@/lib/agents/model";
import { type AgentGraph, computeReach } from "@/lib/agents/reach";
import { readAgentSettings } from "@/lib/agents/settings-store";
import { getToolCatalog } from "@/lib/agents/tool-catalog";
import { withAgentSlot } from "@/lib/agents/usage-store";
import { type AgentIssue, type ValidationContext, validateDefinition } from "@/lib/agents/validate";
import { listCatalog } from "@/lib/ai/catalog";
import { AiError } from "@/lib/ai/errors";
import { findAiProvider } from "@/lib/ai/registry";
import { modelRef } from "@/lib/ai/resolve";
import { hasPrice, usdToMicro } from "@/lib/ai/usage";
import { auditInTransaction } from "@/lib/audit";
import { getEnv } from "@/lib/env";
import {
  type AgentDefinition,
  type AgentDetail,
  type AgentListItem,
  type AgentOptions,
  type AgentPublishPreview,
  type AgentReachTool,
  type AgentVersionDetail,
  type AgentVersionSummary,
  agentDefinitionSchema,
  type CreateAgentInput,
  type PublishAgentInput,
  type SaveAgentDraftInput,
  type UpdateAgentInput,
} from "@/lib/schemas/agent";
import { slugify } from "@/lib/schemas/tenant";
import { notFound, TenantRuleError } from "@/lib/tenant/errors";

/**
 * **Único** leitor e escritor de `agent` e `agent_version` (a LGPD lê e apaga direto). Toda consulta
 * roda em `withTenant` **e** filtra por `tenant_id`: os modelos da plataforma (`tenant_id` nulo) não
 * aparecem aqui. Gravações que mexem no grafo de delegação tomam a trava da organização, para duas
 * não fecharem um ciclo entre si.
 */

export type AgentActor = { userId: string; ip: string | null };

const AGENT_NOT_FOUND = () => notFound("Agente não encontrado.");
const VERSION_NOT_FOUND = () => notFound("Versão não encontrada.");
const conflict = (code: string, message: string, details?: Record<string, unknown>) =>
  new TenantRuleError(409, code, message, details);
const DRAFT_CONFLICT = () =>
  conflict("AGENT_DRAFT_CONFLICT", "O rascunho mudou desde que você o abriu. Recarregue a página.");
const SLUG_TAKEN = () => conflict("AGENT_SLUG_TAKEN", "Já existe um agente com este identificador.");
const ARCHIVED = () =>
  conflict("AGENT_ARCHIVED", "O agente está arquivado. Restaure-o antes de publicar.");

function invalid(issues: AgentIssue[]) {
  const first = issues.find((issue) => issue.level === "refuse");

  return new TenantRuleError(400, "AGENT_INVALID", first?.message ?? "A definição não é válida.", {
    issues,
  });
}

/** O jsonb gravado, com os campos que ele ainda não tiver preenchidos pelo padrão. */
function readDefinition(value: Record<string, unknown>): AgentDefinition {
  const parsed = agentDefinitionSchema.safeParse({ ...emptyDefinition(), ...value });

  return parsed.success ? parsed.data : emptyDefinition();
}

const owned = (tenantId: string, id: string) => and(eq(agent.id, id), eq(agent.tenantId, tenantId));

async function findAgent(tx: Tx, tenantId: string, id: string, { lock = false } = {}) {
  const query = tx.select().from(agent).where(owned(tenantId, id));
  const [row] = await (lock ? query.for("update") : query);
  if (!row) throw AGENT_NOT_FOUND();

  return row;
}

/**
 * Para o que se guarda ligado a um agente (os exemplos): 404 se não for da organização. Com `lock`, as
 * escritas do mesmo agente entram em fila até o fim da transação.
 */
export async function assertOwnAgent(tx: Tx, tenantId: string, id: string, { lock = false } = {}) {
  await findAgent(tx, tenantId, id, { lock });
}

async function findVersion(tx: Tx, tenantId: string, agentId: string, versionId: string) {
  const [row] = await tx
    .select()
    .from(agentVersion)
    .where(
      and(
        eq(agentVersion.id, versionId),
        eq(agentVersion.agentId, agentId),
        eq(agentVersion.tenantId, tenantId),
      ),
    );
  if (!row) throw VERSION_NOT_FOUND();

  return row;
}

async function activeVersion(tx: Tx, tenantId: string, row: AgentRow) {
  return row.activeVersionId
    ? findVersion(tx, tenantId, row.id, row.activeVersionId)
    : null;
}

/** Trava do grafo de delegação da organização, até o fim da transação. */
async function lockGraph(tx: Tx, tenantId: string) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`agents:graph:${tenantId}`}, 0))`,
  );
}

/** Os agentes da organização com a definição da versão ativa. */
async function loadGraph(tx: Tx, tenantId: string): Promise<AgentGraph> {
  const rows = await tx
    .select({
      id: agent.id,
      name: agent.name,
      status: agent.status,
      definition: agentVersion.definition,
    })
    .from(agent)
    .leftJoin(agentVersion, eq(agentVersion.id, agent.activeVersionId))
    .where(eq(agent.tenantId, tenantId));

  return new Map(
    rows.map((row) => [
      row.id,
      { ...row, definition: row.definition ? readDefinition(row.definition) : null },
    ]),
  );
}

/* Contexto da validação: lido antes da transação, para não abrir outra conexão dentro dela. */

export function platformCeilings(): ValidationContext["platform"] {
  const env = getEnv();

  return {
    maxSteps: env.AGENT_MAX_STEPS,
    maxDepth: env.AGENT_MAX_DEPTH,
    budgetMicroUsd: Number(usdToMicro(env.AGENT_RUN_BUDGET_USD)),
    timeoutS: env.AGENT_RUN_TIMEOUT_S,
    maxOutputTokens: env.AI_MAX_OUTPUT_TOKENS,
  };
}

/**
 * O modelo pode rodar? Com referência, é a linha do catálogo (ligada, de um provedor instalado e com
 * preço, porque a chave é a da plataforma). Sem referência, o padrão da organização. Nada aqui chama
 * o modelo.
 */
async function checkModel(
  tenantId: string,
  reference: string | null,
): Promise<ValidationContext["model"]> {
  if (reference) {
    const row = (await listCatalog()).find((model) => modelRef(model) === reference);
    const usable = Boolean(
      row?.enabled && row.kind === "chat" && findAiProvider(row.provider) && hasPrice(row),
    );

    return { usable, capabilities: row?.capabilities ?? [] };
  }

  try {
    const { model } = await resolveAgentModel(tenantId, null);

    return { usable: true, capabilities: model.capabilities };
  } catch (error) {
    if (error instanceof AiError) return { usable: false, capabilities: [] };
    throw error;
  }
}

/**
 * As bases da organização, pela tabela: o cadastro não importa o módulo da base de conhecimento, que sai
 * apagando a pasta. Com ele desligado, nenhuma existe.
 */
async function readBases(tenantId: string): Promise<ValidationContext["bases"]> {
  if (!getEnv().KNOWLEDGE_ENABLED) return new Map();
  const rows = await withTenant(tenantId, (tx) =>
    tx
      .select({ id: knowledgeBase.id, name: knowledgeBase.name, audience: knowledgeBase.audience })
      .from(knowledgeBase)
      .where(eq(knowledgeBase.tenantId, tenantId))
      .orderBy(asc(knowledgeBase.name)),
  );

  return new Map(rows.map(({ id, ...base }) => [id, base]));
}

type Prepared = Pick<ValidationContext, "platform" | "ceiling" | "model" | "catalog" | "bases">;

async function prepare(tenantId: string, definition: AgentDefinition): Promise<Prepared> {
  const [settings, model, bases] = await Promise.all([
    readAgentSettings(tenantId),
    checkModel(tenantId, definition.model),
    readBases(tenantId),
  ]);

  return {
    platform: platformCeilings(),
    ceiling: settings,
    model,
    bases,
    catalog: getToolCatalog(),
  };
}

function check(
  definition: AgentDefinition,
  prepared: Prepared,
  agents: AgentGraph,
  stage: ValidationContext["stage"],
  target: { id: string; name: string },
) {
  return validateDefinition(definition, { ...prepared, agents, stage, agent: target });
}

function reachOf(definition: AgentDefinition, agents: AgentGraph, agentId: string): AgentReachTool[] {
  return computeReach(definition, { catalog: getToolCatalog(), agents, agentId }).map(
    ({ name, title, set, category }) => ({ name, title, set, category }),
  );
}

/** Nome de quem assina cada registro, para a tela. Só ids que já estão nas linhas do tenant. */
async function namesOf(tx: Tx, ids: Array<string | null>) {
  const wanted = [...new Set(ids.filter((id): id is string => id !== null))];
  const rows = wanted.length
    ? await tx.select({ id: user.id, name: user.name }).from(user).where(inArray(user.id, wanted))
    : [];
  const names = new Map(rows.map((row) => [row.id, row.name]));

  return (id: string | null) => (id ? (names.get(id) ?? null) : null);
}

/* Leitura */

export async function listAgents(tenantId: string): Promise<AgentListItem[]> {
  return withTenant(tenantId, async (tx) => {
    const rows = await tx
      .select({ agent, version: agentVersion })
      .from(agent)
      .leftJoin(agentVersion, eq(agentVersion.id, agent.activeVersionId))
      .where(eq(agent.tenantId, tenantId))
      .orderBy(asc(agent.name), asc(agent.id));

    return rows.map(({ agent: row, version }) => {
      // Só a versão publicada: o rascunho não sai para quem só lê.
      const definition = version ? readDefinition(version.definition) : null;

      return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        description: row.description,
        status: row.status,
        activeVersion: version?.number ?? null,
        surfaces: definition?.surfaces ?? [],
        audience: definition?.audience ?? null,
        updatedAt: row.updatedAt.toISOString(),
      };
    });
  });
}

/** Sem `agent:manage`, o rascunho não vai na resposta. */
export async function readAgent(
  tenantId: string,
  id: string,
  { withDraft }: { withDraft: boolean },
): Promise<AgentDetail> {
  const found = await withTenant(tenantId, async (tx) => {
    const row = await findAgent(tx, tenantId, id);
    const version = await activeVersion(tx, tenantId, row);
    const name = await namesOf(tx, [row.draftUpdatedBy, version?.publishedBy ?? null]);

    return { row, version, name };
  });
  const { row, version, name } = found;
  const detail: AgentDetail = {
    id: row.id,
    slug: row.slug,
    name: row.name,
    description: row.description,
    status: row.status,
    updatedAt: row.updatedAt.toISOString(),
    activeVersion: version ? toVersionDetail(version, row.activeVersionId, name) : null,
    draft: null,
  };

  if (!withDraft) return detail;

  const definition = readDefinition(row.draft);
  const prepared = await prepare(tenantId, definition);
  const agents = await withTenant(tenantId, (tx) => loadGraph(tx, tenantId));

  return {
    ...detail,
    draft: {
      definition,
      updatedAt: row.draftUpdatedAt.toISOString(),
      updatedBy: name(row.draftUpdatedBy),
      baseVersion: row.draftBaseVersion,
      hasChanges: !version || definitionHash(definition) !== version.definitionHash,
      issues: check(definition, prepared, agents, "save", { id: row.id, name: row.name }),
    },
  };
}

function toVersionSummary(
  version: AgentVersionRow,
  activeId: string | null,
  name: (id: string | null) => string | null,
): AgentVersionSummary {
  return {
    id: version.id,
    number: version.number,
    active: version.id === activeId,
    changeNote: version.changeNote,
    changedFields: version.changedFields,
    publishedAt: version.publishedAt.toISOString(),
    publishedBy: name(version.publishedBy),
  };
}

function toVersionDetail(
  version: AgentVersionRow,
  activeId: string | null,
  name: (id: string | null) => string | null,
): AgentVersionDetail {
  return {
    ...toVersionSummary(version, activeId, name),
    definition: readDefinition(version.definition),
    definitionHash: version.definitionHash,
    reach: version.reach,
  };
}

export async function listVersions(tenantId: string, id: string): Promise<AgentVersionSummary[]> {
  return withTenant(tenantId, async (tx) => {
    const row = await findAgent(tx, tenantId, id);
    const versions = await tx
      .select()
      .from(agentVersion)
      .where(and(eq(agentVersion.agentId, row.id), eq(agentVersion.tenantId, tenantId)))
      .orderBy(desc(agentVersion.number));
    const name = await namesOf(
      tx,
      versions.map((version) => version.publishedBy),
    );

    return versions.map((version) => toVersionSummary(version, row.activeVersionId, name));
  });
}

export async function readVersion(
  tenantId: string,
  id: string,
  versionId: string,
): Promise<AgentVersionDetail> {
  return withTenant(tenantId, async (tx) => {
    const row = await findAgent(tx, tenantId, id);
    const version = await findVersion(tx, tenantId, row.id, versionId);
    const name = await namesOf(tx, [version.publishedBy]);

    return toVersionDetail(version, row.activeVersionId, name);
  });
}

/**
 * Alcance de uma versão, ou do rascunho quando `includeDraft`. Sem versão pedida e sem acesso ao
 * rascunho, vale a versão ativa (vazio se nunca publicou).
 */
export async function readReach(
  tenantId: string,
  id: string,
  { versionId, includeDraft }: { versionId?: string; includeDraft: boolean },
): Promise<AgentReachTool[]> {
  return withTenant(tenantId, async (tx) => {
    const row = await findAgent(tx, tenantId, id);
    const version = versionId
      ? await findVersion(tx, tenantId, row.id, versionId)
      : includeDraft
        ? null
        : await activeVersion(tx, tenantId, row);
    const source = version?.definition ?? (includeDraft ? row.draft : null);
    if (!source) return [];

    return reachOf(readDefinition(source), await loadGraph(tx, tenantId), row.id);
  });
}

export type AgentTarget = {
  agentId: string;
  version: "draft" | "active" | { id: string };
};

/** O que uma execução precisa saber do agente. `versionId` nulo: rascunho. */
export type RunnableAgent = {
  id: string;
  name: string;
  definition: AgentDefinition;
  definitionHash: string;
  versionId: string | null;
  versionNumber: number | null;
};

/** O agente e a definição a rodar. Quem pode rodar o rascunho é `composeRun` que decide. */
export async function loadRunnable(
  tenantId: string,
  { agentId, version }: AgentTarget,
): Promise<RunnableAgent> {
  return withTenant(tenantId, async (tx) => {
    const row = await findAgent(tx, tenantId, agentId);
    if (row.status === "archived") throw agentError("AGENT_SURFACE_NOT_ALLOWED");

    const found =
      version === "draft"
        ? null
        : version === "active"
          ? await activeVersion(tx, tenantId, row)
          : await findVersion(tx, tenantId, row.id, version.id);
    if (version !== "draft" && !found) throw agentError("AGENT_NOT_PUBLISHED");
    const definition = readDefinition(found?.definition ?? row.draft);

    return {
      id: row.id,
      name: row.name,
      definition,
      definitionHash: found?.definitionHash ?? definitionHash(definition),
      versionId: found?.id ?? null,
      versionNumber: found?.number ?? null,
    };
  });
}

/* Gravação */

/** O slug pedido; sem ele, o do nome, com número quando repetido. */
async function freeSlug(tx: Tx, tenantId: string, name: string, requested?: string) {
  const base = requested ?? (slugify(name).slice(0, AGENT_LIMITS.slug - 4).replace(/-+$/, "") || "agente");
  const rows = await tx
    .select({ slug: agent.slug })
    .from(agent)
    .where(and(eq(agent.tenantId, tenantId), like(agent.slug, `${base}%`)));
  const taken = new Set(rows.map((row) => row.slug));

  if (!taken.has(base)) return base;
  if (requested) throw SLUG_TAKEN();

  let suffix = 2;
  while (taken.has(`${base}-${suffix}`)) suffix += 1;

  return `${base}-${suffix}`;
}

async function insertAgent(
  tx: Tx,
  tenantId: string,
  values: { name: string; description: string; slug?: string; draft: AgentDefinition },
  actor: AgentActor,
  metadata: Record<string, string>,
) {
  const now = new Date();
  const [row] = await tx
    .insert(agent)
    .values({
      tenantId,
      slug: await freeSlug(tx, tenantId, values.name, values.slug),
      name: values.name,
      description: values.description,
      draft: values.draft,
      draftUpdatedAt: now,
      draftUpdatedBy: actor.userId,
      createdBy: actor.userId,
      createdAt: now,
      updatedAt: now,
    })
    .returning({ id: agent.id });
  if (!row) throw new Error("agente não criado");

  await auditInTransaction(tx, "agent.created", {
    actor: { id: actor.userId },
    tenantId,
    target: { type: "agent", id: row.id },
    metadata,
    ip: actor.ip,
  });

  return row.id;
}

/** O ponto de partida dentro do teto desta instalação: sem isso, um teto baixo recusa o 1º salvamento. */
function initialDraft(): AgentDefinition {
  const draft = emptyDefinition();
  const maxSteps = Math.min(draft.limits.maxSteps, getEnv().AGENT_MAX_STEPS);

  return { ...draft, limits: { ...draft.limits, maxSteps } };
}

export async function createAgent(tenantId: string, input: CreateAgentInput, actor: AgentActor) {
  return withAgentSlot(tenantId, (tx) =>
    insertAgent(tx, tenantId, { ...input, draft: initialDraft() }, actor, { source: "new" }),
  );
}

/** Agente novo, em rascunho, com a definição do rascunho do original. */
export async function duplicateAgent(tenantId: string, id: string, actor: AgentActor) {
  return withAgentSlot(tenantId, async (tx) => {
    const source = await findAgent(tx, tenantId, id);

    return insertAgent(
      tx,
      tenantId,
      {
        name: `${source.name.slice(0, AGENT_LIMITS.name - 8)} (cópia)`,
        description: source.description,
        draft: readDefinition(source.draft),
      },
      actor,
      { source: "duplicate", from: source.id },
    );
  });
}

export async function updateAgent(tenantId: string, id: string, changes: UpdateAgentInput) {
  try {
    await withTenant(tenantId, async (tx) => {
      await findAgent(tx, tenantId, id, { lock: true });
      await tx.update(agent).set(changes).where(owned(tenantId, id));
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw SLUG_TAKEN();
    throw error;
  }
}

/** Grava o rascunho, que pode estar incompleto. Devolve os avisos e a data para a próxima gravação. */
export async function saveDraft(
  tenantId: string,
  id: string,
  { definition, draftUpdatedAt }: SaveAgentDraftInput,
  actor: AgentActor,
) {
  const prepared = await prepare(tenantId, definition);
  const previous = new Date(draftUpdatedAt);

  return withTenant(tenantId, async (tx) => {
    await lockGraph(tx, tenantId);
    const row = await findAgent(tx, tenantId, id);
    const agents = await loadGraph(tx, tenantId);
    const issues = check(definition, prepared, agents, "save", { id: row.id, name: row.name });
    if (issues.some((issue) => issue.level === "refuse")) throw invalid(issues);

    // Sempre posterior à anterior, mesmo com duas gravações no mesmo milissegundo.
    const now = new Date(Math.max(Date.now(), previous.getTime() + 1));
    const saved = await tx
      .update(agent)
      .set({ draft: definition, draftUpdatedAt: now, draftUpdatedBy: actor.userId })
      .where(and(owned(tenantId, id), eq(agent.draftUpdatedAt, previous)))
      .returning({ id: agent.id });
    if (saved.length === 0) throw DRAFT_CONFLICT();

    return { draftUpdatedAt: now.toISOString(), issues };
  });
}

/** O que a tela mostra antes de publicar. Não grava nada. */
export async function previewPublish(tenantId: string, id: string): Promise<AgentPublishPreview> {
  const row = await withTenant(tenantId, (tx) => findAgent(tx, tenantId, id));
  const definition = readDefinition(row.draft);
  const prepared = await prepare(tenantId, definition);

  return withTenant(tenantId, async (tx) => {
    const current = await findAgent(tx, tenantId, id);
    const version = await activeVersion(tx, tenantId, current);
    const agents = await loadGraph(tx, tenantId);
    const hash = definitionHash(definition);

    return {
      definitionHash: hash,
      activeVersion: version?.number ?? null,
      hasChanges: hash !== version?.definitionHash,
      changedFields: changedFields(
        version ? readDefinition(version.definition) : null,
        definition,
      ),
      reach: reachOf(definition, agents, current.id),
      issues: check(definition, prepared, agents, "publish", {
        id: current.id,
        name: current.name,
      }),
    };
  });
}

/** Cria a versão `n + 1` e a torna ativa. Só publica o que a pessoa viu na prévia. */
export async function publishAgent(
  tenantId: string,
  id: string,
  { definitionHash: seen, changeNote }: PublishAgentInput,
  actor: AgentActor,
) {
  const draft = await withTenant(tenantId, (tx) => findAgent(tx, tenantId, id));
  const definition = readDefinition(draft.draft);
  if (definitionHash(definition) !== seen) throw DRAFT_CONFLICT();
  const prepared = await prepare(tenantId, definition);

  return withTenant(tenantId, async (tx) => {
    await lockGraph(tx, tenantId);
    const row = await findAgent(tx, tenantId, id, { lock: true });
    if (row.status === "archived") throw ARCHIVED();
    if (definitionHash(readDefinition(row.draft)) !== seen) throw DRAFT_CONFLICT();

    const agents = await loadGraph(tx, tenantId);
    const issues = check(definition, prepared, agents, "publish", { id: row.id, name: row.name });
    if (issues.some((issue) => issue.level === "refuse")) throw invalid(issues);

    const previous = await activeVersion(tx, tenantId, row);
    if (previous?.definitionHash === seen) {
      throw conflict("AGENT_NOTHING_TO_PUBLISH", "O rascunho é igual à versão ativa.");
    }

    const [last] = await tx
      .select({ number: agentVersion.number })
      .from(agentVersion)
      .where(eq(agentVersion.agentId, row.id))
      .orderBy(desc(agentVersion.number))
      .limit(1);
    const number = (last?.number ?? 0) + 1;
    const [version] = await tx
      .insert(agentVersion)
      .values({
        agentId: row.id,
        tenantId,
        number,
        definition,
        definitionHash: seen,
        reach: reachOf(definition, agents, row.id).map((tool) => tool.name),
        changeNote: changeNote || null,
        changedFields: changedFields(
          previous ? readDefinition(previous.definition) : null,
          definition,
        ),
        publishedBy: actor.userId,
      })
      .returning({ id: agentVersion.id });
    if (!version) throw new Error("versão não criada");

    await tx
      .update(agent)
      .set({ status: "published", activeVersionId: version.id, draftBaseVersion: number })
      .where(owned(tenantId, id));
    await auditInTransaction(tx, "agent.published", {
      actor: { id: actor.userId },
      tenantId,
      target: { type: "agent", id: row.id },
      metadata: { version: number, versionId: version.id },
      ip: actor.ip,
    });

    return { id: version.id, number };
  });
}

/** Copia a versão para o rascunho; ela só volta a valer depois de publicada, como versão nova. */
export async function restoreVersionToDraft(
  tenantId: string,
  id: string,
  versionId: string,
  actor: AgentActor,
) {
  await withTenant(tenantId, async (tx) => {
    await lockGraph(tx, tenantId);
    const row = await findAgent(tx, tenantId, id, { lock: true });
    const version = await findVersion(tx, tenantId, row.id, versionId);

    await tx
      .update(agent)
      .set({
        draft: version.definition,
        draftUpdatedAt: new Date(Math.max(Date.now(), row.draftUpdatedAt.getTime() + 1)),
        draftUpdatedBy: actor.userId,
        draftBaseVersion: version.number,
      })
      .where(owned(tenantId, id));
  });
}

export async function archiveAgent(tenantId: string, id: string, actor: AgentActor) {
  await withTenant(tenantId, async (tx) => {
    await lockGraph(tx, tenantId);
    const row = await findAgent(tx, tenantId, id, { lock: true });
    if (row.status === "archived") return;

    await tx.update(agent).set({ status: "archived" }).where(owned(tenantId, id));
    await auditInTransaction(tx, "agent.archived", {
      actor: { id: actor.userId },
      tenantId,
      target: { type: "agent", id: row.id },
      ip: actor.ip,
    });
  });
}

/** Volta a `published` (se tinha versão) ou a `draft`. Restaurar ocupa uma vaga do limite `agents`. */
export async function restoreAgent(tenantId: string, id: string, actor: AgentActor) {
  const current = await withTenant(tenantId, (tx) => findAgent(tx, tenantId, id));
  if (current.status !== "archived") return;

  await withAgentSlot(tenantId, async (tx) => {
    await lockGraph(tx, tenantId);
    const row = await findAgent(tx, tenantId, id, { lock: true });
    if (row.status !== "archived") return;

    await tx
      .update(agent)
      .set({ status: row.activeVersionId ? "published" : "draft" })
      .where(owned(tenantId, id));
    await auditInTransaction(tx, "agent.restored", {
      actor: { id: actor.userId },
      tenantId,
      target: { type: "agent", id: row.id },
      ip: actor.ip,
    });
  });
}

/** Apaga o agente e as versões. Recusa enquanto outro publicado o usar como sub-agente. */
export async function deleteAgent(tenantId: string, id: string, actor: AgentActor) {
  await withTenant(tenantId, async (tx) => {
    await lockGraph(tx, tenantId);
    const row = await findAgent(tx, tenantId, id, { lock: true });
    const users = [...(await loadGraph(tx, tenantId)).values()].filter(
      (other) =>
        other.id !== row.id &&
        other.status === "published" &&
        other.definition?.subagents.some((sub) => sub.agentId === row.id),
    );

    if (users.length > 0) {
      const names = users.map((other) => other.name).join(", ");
      throw conflict(
        "AGENT_IN_USE",
        `Este agente é sub-agente de: ${names}. Tire-o deles antes de excluir.`,
        { agents: users.map(({ id: agentId, name }) => ({ id: agentId, name })) },
      );
    }

    await tx.delete(agent).where(owned(tenantId, id));
    await auditInTransaction(tx, "agent.deleted", {
      actor: { id: actor.userId },
      tenantId,
      target: { type: "agent", id: row.id },
      ip: actor.ip,
    });
  });
}

/** Agentes que podem ser sub-agentes: publicados, internos e, se informado, sem ser o próprio. */
export async function listSubagentOptions(tenantId: string, excludeId?: string) {
  return withTenant(tenantId, async (tx) =>
    [...(await loadGraph(tx, tenantId)).values()]
      .filter(
        (node) =>
          node.id !== excludeId &&
          node.status === "published" &&
          node.definition?.audience === "internal",
      )
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, "pt-BR")),
  );
}

/**
 * O que o editor oferece: conjuntos (com o que o teto barra), modelos, sub-agentes, bases e os tetos. As
 * bases só para quem pode vê-las (`knowledge:read`): a tela delas pede o mesmo.
 */
export async function readOptions(
  tenantId: string,
  { excludeId, withBases }: { excludeId?: string; withBases: boolean },
): Promise<AgentOptions> {
  const [settings, models, subagents, bases] = await Promise.all([
    readAgentSettings(tenantId),
    listCatalog(),
    listSubagentOptions(tenantId, excludeId),
    withBases ? readBases(tenantId) : new Map<string, never>(),
  ]);
  const catalog = getToolCatalog();

  return {
    toolSets: catalog.sets.map((set) => ({
      ...set,
      allowed: settings.toolSets.includes(set.id),
      tools: catalog.tools
        .filter((tool) => tool.set === set.id)
        .map(({ name, title, category }) => ({ name, title, category })),
    })),
    models: models
      .filter(
        (model) =>
          model.enabled && model.kind === "chat" && findAiProvider(model.provider) && hasPrice(model),
      )
      .map((model) => ({
        ref: modelRef(model),
        label: model.label,
        isDefault: model.isDefault,
        reasoning: model.capabilities.includes("reasoning"),
      })),
    subagents,
    knowledgeBases: [...bases].map(([id, base]) => ({ id, ...base })),
    ceilings: platformCeilings(),
  };
}
