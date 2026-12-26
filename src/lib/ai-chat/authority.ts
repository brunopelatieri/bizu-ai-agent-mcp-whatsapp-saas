import { and, eq, gt, sql } from "drizzle-orm";
import { logError } from "@/api/log";
import { getDb } from "@/db";
import { session } from "@/db/schema";
import { type AiSettingRow, isOn, readSettings } from "@/lib/ai-chat/settings-store";
import type { ThreadOwner } from "@/lib/ai-chat/thread-store";
import { permissionsOf } from "@/lib/auth/permissions";
import { AI_CHAT_FEATURE } from "@/lib/billing/constants";
import { hasFeature } from "@/lib/billing/features";
import { findMembership } from "@/lib/tenant/membership";
import { loadRoleCatalog } from "@/lib/tenant/roles";

export type TurnAuthority = ThreadOwner & { sessionId: string };

/** O que vale agora: de onde sai o alcance das ferramentas. */
export type LiveAuthority = {
  role: string;
  tenantName: string;
  permissions: readonly string[];
  setting: AiSettingRow;
};

/**
 * O que autorizou o turno ainda vale? (C34) Relido do banco enquanto ele roda: sessão encerrada ou
 * revogada, pessoa removida, papel sem a permissão, organização suspensa ou em somente leitura, chat
 * desligado ou feature fora do plano param a resposta. Não conseguiu conferir: não vale (`null`).
 */
export async function liveAuthority({
  sessionId,
  userId,
  tenantId,
}: TurnAuthority): Promise<LiveAuthority | null> {
  try {
    const [[alive], member, inPlan, setting] = await Promise.all([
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
      hasFeature(tenantId, AI_CHAT_FEATURE),
      readSettings(tenantId),
    ]);
    if (!alive || !inPlan || !isOn(setting)) return null;
    if (member?.status !== "active" || member.accessMode !== "full") return null;

    const permissions = permissionsOf(await loadRoleCatalog(tenantId), member.role);
    if (!permissions.includes("ai_chat:use")) return null;

    return { role: member.role, tenantName: member.name, permissions, setting };
  } catch (error) {
    logError("Falha ao reconferir o turno do assistente", error);
    return null;
  }
}

export const stillAllowed = async (authority: TurnAuthority) =>
  (await liveAuthority(authority)) !== null;
