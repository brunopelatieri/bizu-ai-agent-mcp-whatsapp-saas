import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { jsonBodyLimit, MINUTE, validationError } from "@/api/guards";
import { blockWhileImpersonating } from "@/api/impersonation";
import { requirePermission, type TenantEnv } from "@/api/permissions";
import { clientKey, rateLimit } from "@/api/rate-limit";
import { handleTenantError } from "@/api/tenant-errors";
import { teamGuards } from "@/lib/ai-chat/routes/guards";
import { AiError } from "@/lib/ai/errors";
import { listTenantKeys, removeTenantKey, saveTenantKey } from "@/lib/ai/keys";
import { findAiProvider, getAiProviders } from "@/lib/ai/registry";
import type { AiProviderModule } from "@/lib/ai/types";
import { AI_CHAT_FEATURE } from "@/lib/billing/constants";
import { hasFeature } from "@/lib/billing/features";
import { confirmIdentity } from "@/lib/lgpd/identity";
import { type AiKeys, removeAiKeySchema, saveAiKeySchema } from "@/lib/schemas/ai-chat";

/**
 * `/api/ai/keys`: a chave própria da organização, só de quem tem `ai_chat:manage` (owner). A chave entra
 * e nunca volta: a resposta traz os quatro últimos caracteres e a situação.
 */
type KeysEnv = TenantEnv & {
  Variables: TenantEnv["Variables"] & { aiProvider: AiProviderModule };
};

export const keysRoutes = new Hono<KeysEnv>();

keysRoutes.onError(handleTenantError);

const mayManage = requirePermission("ai_chat", "manage");

keysRoutes.use("/api/ai/keys/*", ...teamGuards, jsonBodyLimit, mayManage);

async function view(tenantId: string): Promise<AiKeys> {
  const saved = new Map((await listTenantKeys(tenantId)).map((key) => [key.provider, key]));

  return {
    providers: getAiProviders().map(({ id, label }) => {
      const key = saved.get(id);
      return {
        id,
        label,
        key: key
          ? {
              last4: key.last4,
              status: key.status,
              validatedAt: key.validatedAt?.toISOString() ?? null,
              invalidAt: key.invalidAt?.toISOString() ?? null,
            }
          : null,
      };
    }),
  };
}

keysRoutes.get("/api/ai/keys", async (c) => c.json<AiKeys>(await view(c.get("tenant").id)));

/**
 * Freio de quem tenta adivinhar a senha (por pessoa, que pode ter várias organizações) e de quem usaria
 * o teste para conferir chaves alheias (por organização). A falha do provedor também conta.
 */
const limitBy = (name: string, key: (c: Context<KeysEnv>) => string) =>
  rateLimit({ name, limit: 5, windowMs: MINUTE, key, refundOnError: false });

const knownProvider = createMiddleware<KeysEnv>(async (c, next) => {
  const provider = findAiProvider(c.req.param("provider") ?? "");
  if (!provider) return c.json({ error: "Não encontrado." }, 404);
  c.set("aiProvider", provider);
  await next();
});

const writeGuards = [
  blockWhileImpersonating,
  knownProvider,
  limitBy("ai-keys", (c) => c.get("tenant").id),
  limitBy("ai-keys-user", (c) => c.get("user").id),
] as const;

const byOf = (c: Context<KeysEnv>) => ({ actor: { id: c.get("user").id }, ip: clientKey(c) });

keysRoutes.put(
  "/api/ai/keys/:provider",
  ...writeGuards,
  zValidator("json", saveAiKeySchema, validationError),
  async (c) => {
    const { apiKey, identity } = c.req.valid("json");
    const { id } = c.get("tenant");
    if (!(await hasFeature(id, AI_CHAT_FEATURE))) throw new AiError("AI_DISABLED");
    await confirmIdentity(c.get("user"), identity);
    await saveTenantKey(id, c.get("aiProvider"), apiKey, byOf(c));

    return c.json<AiKeys>(await view(id));
  },
);

/** Sem depender do plano: quem perdeu a feature ainda pode tirar a chave do Bizu. */
keysRoutes.delete(
  "/api/ai/keys/:provider",
  ...writeGuards,
  zValidator("json", removeAiKeySchema, validationError),
  async (c) => {
    const { id } = c.get("tenant");
    await confirmIdentity(c.get("user"), c.req.valid("json").identity);
    await removeTenantKey(id, c.get("aiProvider").id, byOf(c));

    return c.json<AiKeys>(await view(id));
  },
);
