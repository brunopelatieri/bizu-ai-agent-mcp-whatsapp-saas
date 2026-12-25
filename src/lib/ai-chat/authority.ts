import { and, eq, gt, sql } from "drizzle-orm";
import { logError } from "@/api/log";
import { getDb } from "@/db";
import { session } from "@/db/schema";
import { chatIsOn } from "@/lib/ai-chat/settings-store";
import type { ThreadOwner } from "@/lib/ai-chat/thread-store";
import { permissionsOf } from "@/lib/auth/permissions";
import { findMembership } from "@/lib/tenant/membership";
import { loadRoleCatalog } from "@/lib/tenant/roles";

export type TurnAuthority = ThreadOwner & { sessionId: string };

/**
 * O que autorizou o turno ainda vale? (C34) Relido do banco enquanto ele roda: sessão encerrada ou
 * revogada, pessoa removida, papel sem a permissão, organização suspensa ou em somente leitura, chat
 * desligado ou feature fora do plano param a resposta. Não conseguiu conferir: não vale.
 */
export async function stillAllowed({ sessionId, userId, tenantId }: TurnAuthority) {
  try {
    const [[alive], member, on] = await Promise.all([
      getDb()
        .select({ id: session.id })
        .from(session)
        .where(
          and(
            eq(session.id, sessionId),
            eq(session.userId, userId),
            gt(session.expiresAt, sql`now()`),
          ),
        ),
      findMembership(userId, tenantId),
      chatIsOn(tenantId),
    ]);
    if (!alive || !on || member?.status !== "active" || member.accessMode !== "full") return false;

    return permissionsOf(await loadRoleCatalog(tenantId), member.role).includes("ai_chat:use");
  } catch (error) {
    logError("Falha ao reconferir o turno do assistente", error);
    return false;
  }
}
