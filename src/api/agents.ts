import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { requireAuth } from "@/api/auth";
import {
  authRateLimit,
  jsonBodyLimit,
  jsonBodyLimitOf,
  sameOrigin,
  validationError,
} from "@/api/guards";
import { blockWhileImpersonating } from "@/api/impersonation";
import { requireOwner, requirePermission, requireTenant, type TenantEnv } from "@/api/permissions";
import { clientKey, rateLimit } from "@/api/rate-limit";
import { handleTenantError } from "@/api/tenant-errors";
import {
  archiveAgent,
  createAgent,
  deleteAgent,
  duplicateAgent,
  listAgents,
  listVersions,
  previewPublish,
  publishAgent,
  readAgent,
  readOptions,
  readReach,
  readVersion,
  restoreAgent,
  restoreVersionToDraft,
  saveDraft,
  updateAgent,
} from "@/lib/agents/agent-store";
import {
  agentsEnabledFor,
  disableAgents,
  identityRequired,
  readAgentSettings,
  updateAgentSettings,
} from "@/lib/agents/settings-store";
import { AGENT_TERMS } from "@/lib/agents/terms";
import { getToolCatalog } from "@/lib/agents/tool-catalog";
import { countAgents, loadAgentLimits, readMonthlyUsage } from "@/lib/agents/usage-store";
import { withTenant } from "@/db/rls";
import { isOwner } from "@/lib/auth/permissions";
import {
  AGENT_AUTO_REPLY_FEATURE,
  AGENT_AUTOMATION_FEATURE,
  AGENTS_FEATURE,
} from "@/lib/billing/constants";
import { loadEffectivePlan, hasFeature } from "@/lib/billing/features";
import { getEnv } from "@/lib/env";
import { confirmIdentity } from "@/lib/lgpd/identity";
import {
  type AgentSettingsView,
  type AgentUsage,
  agentReachQuerySchema,
  createAgentSchema,
  publishAgentSchema,
  saveAgentDraftSchema,
  updateAgentSchema,
  updateAgentSettingsSchema,
} from "@/lib/schemas/agent";

/**
 * `/api/agents/*`: o cadastro dos agentes e o teto da organização (AG1; nada aqui executa um agente).
 * Com `AGENTS_ENABLED` desligado, tudo responde 404. Fora as rotas de configuração, é preciso a
 * feature `agents` no plano e os agentes ligados pelo proprietário. Exceção: em somente leitura, a
 * organização vê, arquiva e exclui o que é dela (`usableOrReadOnly`).
 */
export const agentRoutes = new Hono<TenantEnv>();

const moduleEnabled = createMiddleware(async (c, next) => {
  if (!getEnv().AGENTS_ENABLED) return c.json({ error: "Não encontrado." }, 404);
  c.header("Cache-Control", "no-store");
  await next();
});

agentRoutes.onError(handleTenantError);

// `/api/agents/*` no Hono também casa `/api/agents`.
agentRoutes.use(
  "/api/agents/*",
  moduleEnabled,
  sameOrigin,
  authRateLimit,
  requireAuth,
  requireTenant,
);

const read = requirePermission("agent", "read");
const manage = requirePermission("agent", "manage");

/** A feature do plano e o interruptor da organização, lidos a cada requisição. */
const usable = createMiddleware<TenantEnv>(async (c, next) => {
  const tenantId = c.get("tenant").id;

  if (!(await hasFeature(tenantId, AGENTS_FEATURE))) {
    return c.json({ error: "Seu plano não inclui agentes.", code: "FEATURE_NOT_IN_PLAN" }, 403);
  }
  if (!(await agentsEnabledFor(tenantId))) {
    return c.json(
      { error: "Os agentes estão desligados nesta organização.", code: "AGENTS_DISABLED" },
      403,
    );
  }

  await next();
});

/**
 * Para ver, arquivar e excluir. Em `read_only` a assinatura encerrada já tirou a feature, e a
 * organização ainda precisa alcançar o que é dela. Criar e editar seguem recusados por
 * `requireTenant`.
 */
const usableOrReadOnly = createMiddleware<TenantEnv>(async (c, next) => {
  if (c.get("tenant").accessMode === "read_only") return next();

  return usable(c, next);
});

// A personificação é recusada antes de olhar o plano: o suporte nunca escreve aqui.
const writes = [manage, blockWhileImpersonating, usable, jsonBodyLimit] as const;
/** Arquivar e excluir: as escritas que valem em somente leitura. */
const removals = [manage, blockWhileImpersonating, usableOrReadOnly, jsonBodyLimit] as const;
/** A definição inteira passa dos 16 KB das outras rotas: instruções de até 16.000 caracteres. */
const draftLimit = jsonBodyLimitOf(96 * 1024);

const notFoundParams = <T extends z.ZodType>(schema: T) =>
  zValidator("param", schema, (result, c) => {
    if (!result.success) return c.json({ error: "Não encontrado." }, 404);
  });

const agentParams = notFoundParams(z.object({ id: z.uuid() }));
const versionParams = notFoundParams(z.object({ id: z.uuid(), versionId: z.uuid() }));

const actorOf = (c: Context<TenantEnv>) => ({ userId: c.get("user").id, ip: clientKey(c) });
const canManage = (c: Context<TenantEnv>) => c.get("permissions").includes("agent:manage");

/* Configuração: o teto da organização. Não exige feature nem agentes ligados. */

/** Ligar e ampliar pedem a senha: é também o freio de quem tenta adivinhá-la com a sessão aberta. */
const settingsLimit = rateLimit({
  name: "agent-settings",
  limit: 5,
  windowMs: 60_000,
  key: (c) => c.get("user").id,
});

async function settingsView(c: Context<TenantEnv>): Promise<AgentSettingsView> {
  const tenantId = c.get("tenant").id;
  const [settings, plan] = await Promise.all([
    readAgentSettings(tenantId),
    loadEffectivePlan(tenantId),
  ]);
  const owner = isOwner(c.get("tenant").role);
  const has = (feature: string) => plan?.features.includes(feature) ?? false;

  return {
    settings: {
      ...settings,
      // Quem aceitou o termo é assunto do proprietário.
      terms: settings.terms && { ...settings.terms, acceptedBy: owner ? settings.terms.acceptedBy : null },
    },
    terms: { version: AGENT_TERMS.version, title: AGENT_TERMS.title, paragraphs: [...AGENT_TERMS.paragraphs] },
    toolSets: getToolCatalog().sets.map((set) => ({ ...set })),
    features: {
      agents: has(AGENTS_FEATURE),
      automation: has(AGENT_AUTOMATION_FEATURE),
      autoReply: has(AGENT_AUTO_REPLY_FEATURE),
    },
  };
}

agentRoutes.get("/api/agents/settings", read, async (c) => c.json(await settingsView(c)));

agentRoutes.put(
  "/api/agents/settings",
  requireOwner,
  blockWhileImpersonating,
  settingsLimit,
  jsonBodyLimit,
  zValidator("json", updateAgentSettingsSchema, validationError),
  async (c) => {
    const input = c.req.valid("json");

    await updateAgentSettings(c.get("tenant").id, input, actorOf(c), async () => {
      if (!input.identity) throw identityRequired();
      await confirmIdentity(c.get("user"), input.identity);
    });

    return c.json(await settingsView(c));
  },
);

agentRoutes.post("/api/agents/settings/disable", requireOwner, blockWhileImpersonating, async (c) => {
  await disableAgents(c.get("tenant").id, actorOf(c));

  return c.json(await settingsView(c));
});

/* Cadastro. */

agentRoutes.get("/api/agents/usage", manage, usable, async (c) => {
  const tenantId = c.get("tenant").id;
  const [limits, month, agents] = await Promise.all([
    loadAgentLimits(tenantId),
    readMonthlyUsage(tenantId),
    withTenant(tenantId, (tx) => countAgents(tx, tenantId)),
  ]);

  return c.json<AgentUsage>({
    period: month.period,
    agents: { used: agents, limit: limits.agents },
    runs: { used: month.runs, limit: limits.agent_runs_month },
  });
});

agentRoutes.get("/api/agents/options", manage, usableOrReadOnly, async (c) => {
  const exclude = z.uuid().safeParse(c.req.query("agentId"));

  return c.json(await readOptions(c.get("tenant").id, exclude.data));
});

agentRoutes.get("/api/agents", read, usableOrReadOnly, async (c) =>
  c.json({ agents: await listAgents(c.get("tenant").id) }),
);

agentRoutes.post(
  "/api/agents",
  ...writes,
  zValidator("json", createAgentSchema, validationError),
  async (c) =>
    c.json({ id: await createAgent(c.get("tenant").id, c.req.valid("json"), actorOf(c)) }, 201),
);

agentRoutes.get("/api/agents/:id", read, usableOrReadOnly, agentParams, async (c) =>
  c.json({
    agent: await readAgent(c.get("tenant").id, c.req.valid("param").id, {
      withDraft: canManage(c),
    }),
  }),
);

agentRoutes.patch(
  "/api/agents/:id",
  ...writes,
  agentParams,
  zValidator("json", updateAgentSchema, validationError),
  async (c) => {
    await updateAgent(c.get("tenant").id, c.req.valid("param").id, c.req.valid("json"));

    return c.json({ ok: true });
  },
);

agentRoutes.put(
  "/api/agents/:id/draft",
  manage,
  blockWhileImpersonating,
  usable,
  draftLimit,
  agentParams,
  zValidator("json", saveAgentDraftSchema, validationError),
  async (c) =>
    c.json(
      await saveDraft(c.get("tenant").id, c.req.valid("param").id, c.req.valid("json"), actorOf(c)),
    ),
);

agentRoutes.get("/api/agents/:id/publish/preview", manage, usable, agentParams, async (c) =>
  c.json({ preview: await previewPublish(c.get("tenant").id, c.req.valid("param").id) }),
);

agentRoutes.post(
  "/api/agents/:id/publish",
  ...writes,
  agentParams,
  zValidator("json", publishAgentSchema, validationError),
  async (c) =>
    c.json({
      version: await publishAgent(
        c.get("tenant").id,
        c.req.valid("param").id,
        c.req.valid("json"),
        actorOf(c),
      ),
    }),
);

agentRoutes.get("/api/agents/:id/versions", read, usableOrReadOnly, agentParams, async (c) =>
  c.json({ versions: await listVersions(c.get("tenant").id, c.req.valid("param").id) }),
);

agentRoutes.get("/api/agents/:id/versions/:versionId", read, usableOrReadOnly, versionParams, async (c) => {
  const { id, versionId } = c.req.valid("param");

  return c.json({ version: await readVersion(c.get("tenant").id, id, versionId) });
});

agentRoutes.post(
  "/api/agents/:id/versions/:versionId/restore",
  ...writes,
  versionParams,
  async (c) => {
    const { id, versionId } = c.req.valid("param");
    await restoreVersionToDraft(c.get("tenant").id, id, versionId, actorOf(c));

    return c.json({ ok: true });
  },
);

agentRoutes.post("/api/agents/:id/duplicate", ...writes, agentParams, async (c) =>
  c.json(
    { id: await duplicateAgent(c.get("tenant").id, c.req.valid("param").id, actorOf(c)) },
    201,
  ),
);

agentRoutes.post("/api/agents/:id/archive", ...removals, agentParams, async (c) => {
  await archiveAgent(c.get("tenant").id, c.req.valid("param").id, actorOf(c));

  return c.json({ ok: true });
});

agentRoutes.post("/api/agents/:id/restore", ...writes, agentParams, async (c) => {
  await restoreAgent(c.get("tenant").id, c.req.valid("param").id, actorOf(c));

  return c.json({ ok: true });
});

agentRoutes.delete("/api/agents/:id", ...removals, agentParams, async (c) => {
  await deleteAgent(c.get("tenant").id, c.req.valid("param").id, actorOf(c));

  return c.json({ ok: true });
});

agentRoutes.get("/api/agents/:id/reach", read, usableOrReadOnly, agentParams, async (c) => {
  const query = agentReachQuerySchema.safeParse(c.req.query());
  if (!query.success) return c.json({ error: "Não encontrado." }, 404);

  return c.json({
    reach: await readReach(c.get("tenant").id, c.req.valid("param").id, {
      versionId: query.data.versionId,
      includeDraft: canManage(c),
    }),
  });
});
