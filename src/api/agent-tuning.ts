import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { canManage, manage, notFoundParams, usable, usableOrReadOnly } from "@/api/agent-guards";
import { requireAuth } from "@/api/auth";
import { authRateLimit, jsonBodyLimitOf, sameOrigin, validationError } from "@/api/guards";
import { blockWhileImpersonating } from "@/api/impersonation";
import { requireTenant, type TenantEnv } from "@/api/permissions";
import { handleTenantError } from "@/api/tenant-errors";
import {
  addExamples,
  approveExample,
  archiveExample,
  deleteExample,
  listExamples,
  orderExamples,
  updateExample,
} from "@/lib/agent-tuning/example-store";
import { parseExamples } from "@/lib/agent-tuning/import";
import { promoteRun } from "@/lib/agent-tuning/promote";
import type { RunViewer } from "@/lib/agents/run-store";
import { isOwner } from "@/lib/auth/permissions";
import { getEnv } from "@/lib/env";
import {
  approveExampleSchema,
  exampleBodySchema,
  importExamplesSchema,
  orderExamplesSchema,
  promoteRunSchema,
} from "@/lib/schemas/agent-tuning";

/**
 * Os exemplos dos agentes (módulo `agent_tuning`). Todas as rotas, leituras incluídas, pedem
 * `agent:manage` e recusam sessão personificada: exemplo guarda texto de execução. Com o módulo desligado,
 * tudo responde 404. Montadas em `src/api/app.ts` antes de `agentRoutes`, com a própria cadeia de guardas.
 */
export const agentTuningRoutes = new Hono<TenantEnv>();

agentTuningRoutes.onError(handleTenantError);

const moduleEnabled = createMiddleware(async (c, next) => {
  const env = getEnv();
  if (!env.AGENTS_ENABLED || !env.AGENT_TUNING_ENABLED) {
    return c.json({ error: "Não encontrado." }, 404);
  }
  c.header("Cache-Control", "no-store");
  await next();
});

// `/*` no Hono também casa o caminho sem a barra.
for (const path of ["/api/agents/:id/examples/*", "/api/agents/runs/:runId/promote"]) {
  agentTuningRoutes.use(
    path,
    moduleEnabled,
    sameOrigin,
    authRateLimit,
    requireAuth,
    requireTenant,
    manage,
    blockWhileImpersonating,
  );
}

const agentParams = notFoundParams(z.object({ id: z.uuid() }));
const exampleParams = notFoundParams(z.object({ id: z.uuid(), exampleId: z.uuid() }));
const runParams = notFoundParams(z.object({ runId: z.uuid() }));

/** Dois textos de 2.000 caracteres em UTF-8, ou a lista com os ids de todos. */
const body = jsonBodyLimitOf(64 * 1024);
const fileBody = jsonBodyLimitOf(3 * 1024 * 1024);

const actorOf = (c: Context<TenantEnv>) => ({ userId: c.get("user").id });
const viewerOf = (c: Context<TenantEnv>): RunViewer => ({
  userId: c.get("user").id,
  tenantId: c.get("tenant").id,
  owner: isOwner(c.get("tenant").role),
  manage: canManage(c),
});

agentTuningRoutes.get("/api/agents/:id/examples", usableOrReadOnly, agentParams, async (c) =>
  c.json(await listExamples(c.get("tenant").id, c.req.valid("param").id)),
);

agentTuningRoutes.post(
  "/api/agents/:id/examples",
  usable,
  body,
  agentParams,
  zValidator("json", exampleBodySchema, validationError),
  async (c) => {
    const [id] = await addExamples(
      c.get("tenant").id,
      c.req.valid("param").id,
      [{ ...c.req.valid("json"), source: "manual" }],
      actorOf(c),
    );

    return c.json({ id }, 201);
  },
);

agentTuningRoutes.post(
  "/api/agents/:id/examples/import",
  usable,
  fileBody,
  agentParams,
  zValidator("json", importExamplesSchema, validationError),
  async (c) => {
    const { accepted, refused } = parseExamples(c.req.valid("json").content);
    const ids = await addExamples(
      c.get("tenant").id,
      c.req.valid("param").id,
      accepted.map((example) => ({ ...example, source: "import" as const })),
      actorOf(c),
    );

    return c.json({ imported: ids.length, refused });
  },
);

agentTuningRoutes.put(
  "/api/agents/:id/examples/order",
  usable,
  body,
  agentParams,
  zValidator("json", orderExamplesSchema, validationError),
  async (c) => {
    await orderExamples(c.get("tenant").id, c.req.valid("param").id, c.req.valid("json").ids);

    return c.json({ ok: true });
  },
);

agentTuningRoutes.patch(
  "/api/agents/:id/examples/:exampleId",
  usable,
  body,
  exampleParams,
  zValidator("json", exampleBodySchema, validationError),
  async (c) => {
    const { id, exampleId } = c.req.valid("param");
    await updateExample(c.get("tenant").id, id, exampleId, c.req.valid("json"));

    return c.json({ ok: true });
  },
);

agentTuningRoutes.delete("/api/agents/:id/examples/:exampleId", usable, exampleParams, async (c) => {
  const { id, exampleId } = c.req.valid("param");
  await deleteExample(c.get("tenant").id, id, exampleId);

  return c.json({ ok: true });
});

agentTuningRoutes.post(
  "/api/agents/:id/examples/:exampleId/approve",
  usable,
  body,
  exampleParams,
  zValidator("json", approveExampleSchema, validationError),
  async (c) => {
    const { id, exampleId } = c.req.valid("param");
    const { contentHash } = c.req.valid("json");
    await approveExample(c.get("tenant").id, id, exampleId, contentHash, actorOf(c));

    return c.json({ ok: true });
  },
);

agentTuningRoutes.post(
  "/api/agents/:id/examples/:exampleId/archive",
  usable,
  exampleParams,
  async (c) => {
    const { id, exampleId } = c.req.valid("param");
    await archiveExample(c.get("tenant").id, id, exampleId);

    return c.json({ ok: true });
  },
);

agentTuningRoutes.post(
  "/api/agents/runs/:runId/promote",
  usable,
  body,
  runParams,
  zValidator("json", promoteRunSchema, validationError),
  async (c) => {
    const { input, output } = c.req.valid("json");

    return c.json(
      await promoteRun(viewerOf(c), c.req.valid("param").runId, { input, output }),
      201,
    );
  },
);
