import { and, eq, gt, isNull, sql } from "drizzle-orm";
import { isBanned } from "@/api/auth";
import { logError } from "@/api/log";
import { getDb } from "@/db";
import { session, user } from "@/db/schema";
import { buildAdminInstructions } from "@/lib/ai-chat/instructions";
import {
  adminChatIsOn,
  mayUseAdminChat,
  readAdminChat,
} from "@/lib/ai-chat/platform/setting-store";
import type { ThreadOwner } from "@/lib/ai-chat/thread-store";
import { bindTools } from "@/lib/ai-chat/tools";
import { startTurn } from "@/lib/ai-chat/turn";
import { listCatalog } from "@/lib/ai/catalog";
import { AiError } from "@/lib/ai/errors";
import { modelRef, resolveModel } from "@/lib/ai/resolve";
import type { ToolPrincipal } from "@/lib/auth/principal";
import { toAuthUser } from "@/lib/auth/types";
import { getEnv } from "@/lib/env";
import type { AdminChatRequest } from "@/lib/schemas/ai-chat";
import type { ToolAccess } from "@/lib/tools/types";

/**
 * O turno do assistente da administração (C24): o motor da equipe com o plano daqui. Só o conjunto
 * `plataforma`, que só lê, sempre com a chave da plataforma e sem a cota de organização nenhuma.
 */

type Admin = { userId: string; sessionId: string };

const ACCESS: ToolAccess = {
  role: "platform_owner",
  tenantName: null,
  // As ferramentas da plataforma não pedem permissão de organização: quem as abre é `requirePlatform`.
  permissions: [],
  locks: { write: false, configure: false, delete: false },
  sets: ["plataforma"],
};

const principalOf = (userId: string, threadId: string): ToolPrincipal => ({
  via: "assistant",
  viaId: threadId,
  budgetKey: `user:${userId}:platform`,
  userId,
  scope: "platform",
  tenantId: null,
  app: "Assistente",
});

/**
 * O que autorizou o turno ainda vale? (C34) Sessão encerrada, papel perdido, 2FA desligado, conta banida
 * ou interruptor desligado param a resposta. Não conseguiu conferir: não vale.
 */
async function stillAdmin({ userId, sessionId }: Admin): Promise<boolean> {
  try {
    const [[row], setting] = await Promise.all([
      getDb()
        .select({ person: user })
        .from(session)
        .innerJoin(user, eq(user.id, session.userId))
        .where(
          and(
            eq(session.id, sessionId),
            eq(session.userId, userId),
            isNull(session.impersonatedBy),
            gt(session.expiresAt, sql`now()`),
          ),
        ),
      readAdminChat(),
    ]);
    if (!row || isBanned(row.person)) return false;
    if (getEnv().EMAIL_VERIFICATION_REQUIRED && !row.person.emailVerified) return false;

    return mayUseAdminChat(toAuthUser({ user: row.person, session: {} })) && adminChatIsOn(setting);
  } catch (error) {
    logError("Falha ao reconferir o turno do assistente da administração", error);
    return false;
  }
}

export function runAdminTurn(admin: Admin, request: AdminChatRequest): Promise<Response> {
  const owner: ThreadOwner = { tenantId: null, userId: admin.userId };

  return startTurn({
    owner,
    request,
    plan: async (thread) => {
      const chosen =
        thread?.modelId && (await listCatalog()).find((model) => model.id === thread.modelId);
      const resolved = await resolveModel({
        tenantId: null,
        surface: "admin",
        threadModel: chosen ? modelRef(chosen) : null,
      });

      // Modelo que não chama ferramentas só conversa, e as instruções dizem isso a ele.
      const consults = resolved.model.capabilities.includes("tools");
      const instructions = buildAdminInstructions({ consults });
      const stillAllowed = () => stillAdmin(admin);
      if (!consults) return { resolved, instructions, stillAllowed };

      const tools = await bindTools(principalOf(admin.userId, request.threadId), async () =>
        (await stillAllowed()) ? ACCESS : null,
      );
      if (!tools) throw new AiError("AI_DISABLED");

      return { resolved, instructions, ...tools };
    },
  });
}
