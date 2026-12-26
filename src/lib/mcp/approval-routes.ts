import { type Context, Hono } from "hono";
import { every } from "hono/combine";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { requireAuth } from "@/api/auth";
import { MINUTE, sameOrigin, validId } from "@/api/guards";
import { blockMutationsWhileImpersonating, blockWhileImpersonating } from "@/api/impersonation";
import { requirePermission, requireTenant, type TenantEnv } from "@/api/permissions";
import { clientKey, rateLimit } from "@/api/rate-limit";
import { handleTenantError } from "@/api/tenant-errors";
import { countApprovals, decide, listApprovals } from "@/lib/mcp/approvals";
import { noStore, refusePrincipal, whenEnabled } from "@/lib/mcp/route-guards";
import { asPerson } from "@/lib/tools/as-person";

/**
 * As aprovações de exclusão da própria pessoa. Os `GET` só leem: quem decide é o `POST` do botão, com o
 * cookie da sessão. Assistente nenhum chega aqui, nem por token nem pelo principal.
 */
export const approvalRoutes = new Hono<TenantEnv>();

approvalRoutes.onError(handleTenantError);

// Limite próprio: o menu busca o contador em toda tela, e uma equipe divide o IP. No comum (`auth`), ele
// tiraria a vez das outras rotas.
const limit = rateLimit({ name: "assistant-approvals", limit: 240, windowMs: MINUTE });
const guard = every(whenEnabled, noStore, refusePrincipal, sameOrigin, limit);
const canConnect = requirePermission("assistant", "connect");
const personOf = (c: Context<TenantEnv>) => ({
  tenantId: c.get("tenant").id,
  userId: c.get("user").id,
});

approvalRoutes.get(
  "/api/me/assistants/approvals",
  guard,
  requireAuth,
  requireTenant,
  canConnect,
  blockMutationsWhileImpersonating,
  async (c) => c.json({ items: await listApprovals(personOf(c), asPerson(c)) }),
);

/** Só o número, para o menu: não lê registro nenhum. */
approvalRoutes.get(
  "/api/me/assistants/approvals/count",
  guard,
  requireAuth,
  requireTenant,
  canConnect,
  blockMutationsWhileImpersonating,
  async (c) => c.json({ pending: await countApprovals(personOf(c)) }),
);

async function answer(c: Context<TenantEnv>, id: string, decision: "approve" | "refuse") {
  const result = await decide(personOf(c), id, decision, asPerson(c), clientKey(c));
  switch (result?.kind) {
    case undefined:
      return c.json({ error: "Não encontrado." }, 404);
    case "executed":
    case "refused":
      return c.json({ status: result.kind });
    case "unavailable":
      return c.json(
        { error: "Este pedido venceu ou já foi decidido.", code: "APPROVAL_UNAVAILABLE" },
        409,
      );
    case "changed":
      return c.json(
        {
          error: "O registro mudou depois do pedido, e nada foi excluído. Peça de novo ao assistente ou exclua pela tela do cadastro.",
          code: "APPROVAL_CHANGED",
        },
        409,
      );
    case "failed": {
      // A recusa da própria rota (permissão, organização em somente leitura), com as palavras dela.
      const { error, code } = (result.data ?? {}) as { error?: string; code?: string };
      return c.json(
        { error: error ?? "Não foi possível excluir.", code },
        result.status as ContentfulStatusCode,
      );
    }
    case "unknown":
      return c.json(
        {
          error: "Não deu para confirmar se a exclusão foi feita. Confira o registro antes de tentar de novo.",
          code: "APPROVAL_UNKNOWN",
        },
        500,
      );
  }
}

for (const decision of ["approve", "refuse"] as const) {
  approvalRoutes.post(
    `/api/me/assistants/approvals/:id/${decision}`,
    guard,
    requireAuth,
    requireTenant,
    canConnect,
    blockWhileImpersonating,
    validId,
    (c) => answer(c, c.req.valid("param").id, decision),
  );
}
