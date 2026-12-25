import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { type AuthEnv, requireAuth, requirePlatform } from "@/api/auth";
import { authRateLimit, jsonBodyLimit, sameOrigin, validationError } from "@/api/guards";
import { blockWhileImpersonating } from "@/api/impersonation";
import { clientKey, rateLimit } from "@/api/rate-limit";
import { handleTenantError } from "@/api/tenant-errors";
import { dailyCeilings, platformSpendToday } from "@/lib/ai/budget";
import { createModel, deleteModel, listCatalog, toAdminModel, updateModel } from "@/lib/ai/catalog";
import { platformKey } from "@/lib/ai/keys";
import { getAiProviders } from "@/lib/ai/registry";
import { microToUsd } from "@/lib/ai/usage";
import { readUsageReport } from "@/lib/ai/usage-store";
import { aiLayerEnabled } from "@/lib/env";
import { confirmIdentity } from "@/lib/lgpd/identity";
import {
  type AdminAiModel,
  type AdminAiProvider,
  type AdminAiUsage,
  aiUsageQuerySchema,
  createAiModelSchema,
  deleteAiModelSchema,
  updateAiModelSchema,
} from "@/lib/schemas/ai";

/**
 * `/api/admin/ai/*`: provedores, catálogo de modelos e uso da IA. Sem nenhum módulo que use modelo
 * (`aiLayerEnabled`), tudo responde 404.
 *
 * - provedores e catálogo: só `platform_owner`; escrita pede senha (e código, com 2FA), é barrada na
 *   personificação e auditada sem `tenant_id`;
 * - uso e custo: também `platform_support`. Só contagens: nenhum dado de pessoa nem de conversa.
 *
 * Nenhuma resposta traz chave, nem parte dela. Montado antes de `adminRoutes`, com a própria cadeia de
 * guardas.
 */
export const adminAiRoutes = new Hono<AuthEnv>();

const aiModuleEnabled = createMiddleware(async (c, next) => {
  if (!aiLayerEnabled()) return c.json({ error: "Não encontrado." }, 404);
  c.header("Cache-Control", "no-store");
  await next();
});

adminAiRoutes.onError(handleTenantError);
adminAiRoutes.use(
  "/api/admin/ai/*",
  aiModuleEnabled,
  sameOrigin,
  jsonBodyLimit,
  authRateLimit,
  requireAuth,
  requirePlatform(),
);

const ownerOnly = requirePlatform(["platform_owner"]);
/** Cada escrita pede a senha: é também o freio de quem tenta adivinhá-la com a sessão aberta. */
const writeLimit = rateLimit({
  name: "admin-ai-models",
  limit: 5,
  windowMs: 60_000,
  key: (c) => c.get("user").id,
});
const writeGuards = [ownerOnly, blockWhileImpersonating, writeLimit] as const;

const modelParams = zValidator("param", z.object({ id: z.uuid() }), (result, c) => {
  if (!result.success) return c.json({ error: "Não encontrado." }, 404);
});

const actorOf = (c: Context<AuthEnv>) => ({
  actor: { type: "platform" as const, id: c.get("user").id },
  ip: clientKey(c),
});

adminAiRoutes.get("/api/admin/ai/providers", ownerOnly, (c) =>
  c.json<{ providers: AdminAiProvider[] }>({
    providers: getAiProviders().map((provider) => ({
      id: provider.id,
      label: provider.label,
      envKey: provider.envKey,
      hasKey: platformKey(provider) !== null,
    })),
  }),
);

adminAiRoutes.get("/api/admin/ai/models", ownerOnly, async (c) =>
  c.json<{ models: AdminAiModel[] }>({
    models: (await listCatalog({ fresh: true })).map(toAdminModel),
  }),
);

adminAiRoutes.post(
  "/api/admin/ai/models",
  ...writeGuards,
  zValidator("json", createAiModelSchema, validationError),
  async (c) => {
    const { identity, ...model } = c.req.valid("json");
    await confirmIdentity(c.get("user"), identity);

    return c.json({ model: await createModel(model, actorOf(c)) }, 201);
  },
);

adminAiRoutes.patch(
  "/api/admin/ai/models/:id",
  ...writeGuards,
  modelParams,
  zValidator("json", updateAiModelSchema, validationError),
  async (c) => {
    const { identity, ...changes } = c.req.valid("json");
    await confirmIdentity(c.get("user"), identity);

    return c.json({ model: await updateModel(c.req.valid("param").id, changes, actorOf(c)) });
  },
);

adminAiRoutes.delete(
  "/api/admin/ai/models/:id",
  ...writeGuards,
  modelParams,
  zValidator("json", deleteAiModelSchema, validationError),
  async (c) => {
    await confirmIdentity(c.get("user"), c.req.valid("json").identity);
    await deleteModel(c.req.valid("param").id, actorOf(c));

    return c.json({ ok: true });
  },
);

adminAiRoutes.get(
  "/api/admin/ai/usage",
  zValidator("query", aiUsageQuerySchema, validationError),
  async (c) => {
    const { days } = c.req.valid("query");
    const [report, spend] = await Promise.all([readUsageReport(days), platformSpendToday()]);
    const ceilings = dailyCeilings();
    const totals = (row: {
      turns: number;
      failures: number;
      platformCost: string;
      tenantCost: string;
    }) => ({
      turns: row.turns,
      failures: row.failures,
      platformUsd: microToUsd(BigInt(row.platformCost)),
      tenantUsd: microToUsd(BigInt(row.tenantCost)),
    });

    return c.json<AdminAiUsage>({
      days,
      since: report.since.toISOString().slice(0, 10),
      today: {
        spentUsd: microToUsd(spend.total),
        budgetUsd: microToUsd(ceilings.total),
        tenantShareUsd: microToUsd(ceilings.perTenant),
      },
      byTenantDay: report.byTenantDay.map((row) => ({
        day: row.day,
        tenantId: row.tenantId,
        tenantName: row.tenantName,
        ...totals(row),
      })),
      truncated: report.truncated,
      byModel: report.byModel.map((row) => ({
        provider: row.provider,
        modelId: row.modelId,
        inputTokens: Number(row.inputTokens),
        outputTokens: Number(row.outputTokens),
        ...totals(row),
      })),
    });
  },
);
