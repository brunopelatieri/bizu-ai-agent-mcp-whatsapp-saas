import { zValidator } from "@hono/zod-validator";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { z } from "zod";
import { requirePermission, type TenantEnv } from "@/api/permissions";
import { clientKey } from "@/api/rate-limit";
import { agentsEnabledFor } from "@/lib/agents/settings-store";
import { AGENTS_FEATURE } from "@/lib/billing/constants";
import { hasFeature } from "@/lib/billing/features";

/** Os guardas comuns do cadastro (`agents.ts`) e das execuções (`agent-runs.ts`). */

export const read = requirePermission("agent", "read");
export const manage = requirePermission("agent", "manage");

/** A feature do plano e o interruptor da organização, lidos a cada requisição. */
export const usable = createMiddleware<TenantEnv>(async (c, next) => {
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
export const usableOrReadOnly = createMiddleware<TenantEnv>(async (c, next) => {
  if (c.get("tenant").accessMode === "read_only") return next();

  return usable(c, next);
});

export const notFoundParams = <T extends z.ZodType>(schema: T) =>
  zValidator("param", schema, (result, c) => {
    if (!result.success) return c.json({ error: "Não encontrado." }, 404);
  });

export const actorOf = (c: Context<TenantEnv>) => ({ userId: c.get("user").id, ip: clientKey(c) });
export const canManage = (c: Context<TenantEnv>) => c.get("permissions").includes("agent:manage");
