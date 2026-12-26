import { and, eq, gt, sql } from "drizzle-orm";
import { logError } from "@/api/log";
import { phoneVerificationRequired } from "@/api/phone-gate";
import { getDb } from "@/db";
import { portalSession, portalUser } from "@/db/schema";
import { buildPortalInstructions } from "@/lib/ai-chat/instructions";
import { portalError } from "@/lib/ai-chat/portal/errors";
import { type AiSettingRow, modelPreferences, portalSetting } from "@/lib/ai-chat/settings-store";
import type { PortalOwner } from "@/lib/ai-chat/thread-store";
import { bindTools } from "@/lib/ai-chat/tools";
import { startTurn } from "@/lib/ai-chat/turn";
import { AiError } from "@/lib/ai/errors";
import { resolveModel } from "@/lib/ai/resolve";
import type { ToolPrincipal } from "@/lib/auth/principal";
import { portalAccessBarred } from "@/lib/lgpd/deletion";
import { portalPhoneGatePasses } from "@/lib/phone/gate";
import { findPortalCustomer } from "@/lib/portal/access";
import type { PortalChatRequest } from "@/lib/schemas/ai-chat";
import type { ToolAccess } from "@/lib/tools/types";

/**
 * O turno do assistente do portal (AC8): o motor da equipe com o plano daqui. Quem pergunta é cliente da
 * organização, o conjunto é só o `portal`, que lê a própria ficha, e os limites são os do owner.
 */

type PortalPerson = { owner: PortalOwner; sessionId: string };

export type PortalTurnInput = PortalPerson & {
  tenantName: string;
  setting: AiSettingRow;
  request: PortalChatRequest;
};

const accessOf = (tenantName: string): ToolAccess => ({
  // Cliente não tem papel nem permissão da equipe: quem abre a leitura é `requirePortalAuth`.
  role: "",
  tenantName,
  permissions: [],
  locks: { write: false, configure: false, delete: false },
  sets: ["portal"],
});

const principalOf = (
  { tenantId, portalUserId, customerId }: PortalOwner,
  threadId: string,
): ToolPrincipal => ({
  via: "assistant",
  viaId: threadId,
  budgetKey: `portal:${portalUserId}:${tenantId}`,
  userId: null,
  portal: { portalUserId, customerId },
  scope: "portal",
  tenantId,
  app: "Assistente",
});

/**
 * O que autorizou o turno ainda vale? (C34) As barreiras de `requirePortalAuth` e de
 * `requirePortalTenant`, mais o plano e os interruptores. Não conseguiu conferir: não vale.
 */
async function stillCustomer({ owner, sessionId }: PortalPerson): Promise<boolean> {
  const { tenantId, portalUserId, customerId } = owner;
  try {
    const [[person], customer, setting, barred, phoneOk] = await Promise.all([
      getDb()
        .select({ emailVerified: portalUser.emailVerified })
        .from(portalSession)
        .innerJoin(portalUser, eq(portalUser.id, portalSession.userId))
        .where(
          and(
            eq(portalSession.id, sessionId),
            eq(portalSession.userId, portalUserId),
            gt(portalSession.expiresAt, sql`now()`),
          ),
        ),
      findPortalCustomer(portalUserId, tenantId),
      portalSetting(tenantId),
      portalAccessBarred(portalUserId),
      phoneVerificationRequired() ? portalPhoneGatePasses(portalUserId, tenantId) : true,
    ]);
    if (!person?.emailVerified || barred || !phoneOk || !setting) return false;

    return (
      customer?.id === customerId &&
      customer.status === "active" &&
      customer.tenantStatus === "active" &&
      customer.accessMode === "full"
    );
  } catch (error) {
    logError("Falha ao reconferir o turno do assistente do portal", error);
    return false;
  }
}

export function runPortalTurn(input: PortalTurnInput): Promise<Response> {
  const { owner, tenantName, setting, request } = input;

  return startTurn({
    owner,
    request,
    shownError: portalError,
    plan: async () => {
      const resolved = await resolveModel(
        { tenantId: owner.tenantId, surface: "portal" },
        { preferences: modelPreferences },
      );

      // Modelo que não chama ferramentas só conversa, e as instruções dizem isso a ele.
      const consults = resolved.model.capabilities.includes("tools");
      const plan = {
        resolved,
        instructions: buildPortalInstructions({
          tenantName,
          portalInstructions: setting.portalInstructions,
          consults,
        }),
        portal: {
          dailyPerCustomer: setting.portalDailyPerCustomer,
          monthlyCap: setting.portalMonthlyCap,
        },
      };
      const stillAllowed = () => stillCustomer(input);
      if (!consults) return { ...plan, stillAllowed };

      const tools = await bindTools(principalOf(owner, request.threadId), async () =>
        (await stillAllowed()) ? accessOf(tenantName) : null,
      );
      if (!tools) throw new AiError("AI_DISABLED");

      return { ...plan, ...tools };
    },
  });
}
