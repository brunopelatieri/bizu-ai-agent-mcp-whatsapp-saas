import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { z } from "zod";
import { canManage, manage, notFoundParams, read, usable, usableOrReadOnly } from "@/api/agent-guards";
import { jsonBodyLimitOf, validationError } from "@/api/guards";
import { blockWhileImpersonating } from "@/api/impersonation";
import type { TenantEnv } from "@/api/permissions";
import { rateLimit } from "@/api/rate-limit";
import { composeRun, previewOf } from "@/lib/agents/compose";
import { agentError } from "@/lib/agents/errors";
import { AGENT_RUN_LIMITS } from "@/lib/agents/limits";
import type { RunAuthority } from "@/lib/agents/recheck";
import {
  eraseRunContent,
  listRuns,
  readRun,
  requestCancel,
  type RunViewer,
} from "@/lib/agents/run-store";
import { startRun } from "@/lib/agents/runner";
import { stopTree } from "@/lib/agents/tree";
import { isOwner } from "@/lib/auth/permissions";
import {
  type AgentRunEvent,
  agentRunsQuerySchema,
  playgroundPreviewSchema,
  playgroundRunSchema,
} from "@/lib/schemas/agent-runs";

/**
 * O playground e o registro de execuções. Montado dentro de `agentRoutes`, **antes** de `/api/agents/:id`:
 * herda o módulo ligado, a sessão e a organização. Sessão personificada não roda nem lê nada daqui (A41):
 * o registro traz o que a pessoa consultou.
 */
export const agentRunRoutes = new Hono<TenantEnv>();

const agentParams = notFoundParams(z.object({ id: z.uuid() }));
const runParams = notFoundParams(z.object({ runId: z.uuid() }));

const viewerOf = (c: Context<TenantEnv>): RunViewer => ({
  userId: c.get("user").id,
  tenantId: c.get("tenant").id,
  owner: isOwner(c.get("tenant").role),
  manage: canManage(c),
});

const playgroundAuthority = (c: Context<TenantEnv>): RunAuthority => ({
  userId: c.get("user").id,
  tenantId: c.get("tenant").id,
  sessionId: c.get("session").id,
  permission: "agent:manage",
});

/** Falha do servidor também conta: cada tentativa pode já ter chamado o modelo. */
const runLimit = rateLimit({
  name: "agent-run",
  limit: AGENT_RUN_LIMITS.interactivePerMinute,
  windowMs: 60_000,
  key: (c) => c.get("user").id,
  refundOnError: false,
  refusal: { error: "Muitos testes em pouco tempo. Espere um minuto.", code: "RATE_LIMITED" },
});

/** O pedido (8.000 caracteres) e a conversa de teste (16.000), com folga para o UTF-8. */
const runBody = jsonBodyLimitOf(128 * 1024);

const testing = [manage, blockWhileImpersonating, usable] as const;

agentRunRoutes.post(
  "/api/agents/:id/playground/preview",
  ...testing,
  runBody,
  agentParams,
  zValidator("json", playgroundPreviewSchema, validationError),
  async (c) => {
    const { version, overrides } = c.req.valid("json");
    const plan = await composeRun({
      target: { agentId: c.req.valid("param").id, version },
      mode: "playground",
      authority: playgroundAuthority(c),
      overrides,
    });

    return c.json({ preview: previewOf(plan) });
  },
);

agentRunRoutes.post(
  "/api/agents/:id/playground",
  ...testing,
  runLimit,
  runBody,
  agentParams,
  zValidator("json", playgroundRunSchema, validationError),
  async (c) => {
    const { version, overrides, input, history, real } = c.req.valid("json");
    if (real) throw agentError("AGENT_REAL_NOT_AVAILABLE");

    const plan = await composeRun({
      target: { agentId: c.req.valid("param").id, version },
      mode: "playground",
      authority: playgroundAuthority(c),
      overrides,
    });
    const { events } = await startRun(plan, { text: input, history });

    return new Response(events.pipeThrough(asLines()), {
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
        // Sem isto um proxy junta os pedaços e a resposta aparece de uma vez.
        "X-Accel-Buffering": "no",
      },
    });
  },
);

function asLines() {
  const encoder = new TextEncoder();

  return new TransformStream<AgentRunEvent, Uint8Array>({
    transform(event, controller) {
      controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
    },
  });
}

agentRunRoutes.get(
  "/api/agents/runs",
  read,
  blockWhileImpersonating,
  usableOrReadOnly,
  zValidator("query", agentRunsQuerySchema, validationError),
  async (c) => c.json(await listRuns(viewerOf(c), c.req.valid("query"))),
);

agentRunRoutes.get(
  "/api/agents/runs/:runId",
  read,
  blockWhileImpersonating,
  usableOrReadOnly,
  runParams,
  async (c) => c.json({ run: await readRun(viewerOf(c), c.req.valid("param").runId) }),
);

// Parar e apagar não dependem do plano nem de os agentes estarem ligados: só reduzem.
agentRunRoutes.post(
  "/api/agents/runs/:runId/stop",
  read,
  blockWhileImpersonating,
  runParams,
  async (c) => {
    const rootRunId = await requestCancel(viewerOf(c), c.req.valid("param").runId);
    if (rootRunId) stopTree(rootRunId);

    return c.json({ stopping: rootRunId !== null });
  },
);

agentRunRoutes.delete(
  "/api/agents/runs/:runId/content",
  read,
  blockWhileImpersonating,
  runParams,
  async (c) => {
    await eraseRunContent(viewerOf(c), c.req.valid("param").runId);

    return c.json({ ok: true });
  },
);
