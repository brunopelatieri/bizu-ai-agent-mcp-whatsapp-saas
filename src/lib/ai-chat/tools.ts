import { liveAuthority, type LiveAuthority, type TurnAuthority } from "@/lib/ai-chat/authority";
import type { TurnPlan } from "@/lib/ai-chat/composer";
import { MAX_TOOL_CALLS, MAX_TOOL_OUTPUT_BYTES } from "@/lib/ai-chat/limits";
import { allowedSets } from "@/lib/ai-chat/sets";
import type { AiSettingRow } from "@/lib/ai-chat/settings-store";
import { toAiSdkTools, toolStops } from "@/lib/ai/tool-adapter";
import type { ToolPrincipal } from "@/lib/auth/principal";
import { AI_SET_LABELS, type AiToolSet } from "@/lib/schemas/ai-chat";
import { TOOLS } from "@/lib/tools/catalog";
import { selectTools } from "@/lib/tools/registry";
import type { ToolAccess } from "@/lib/tools/types";

/**
 * As ferramentas de um turno da equipe: quem age e o que alcança. Só restringe. Quem autoriza é a rota
 * que a ferramenta chama, com a sessão de permissões da pessoa relida ali.
 */

/** O teto da organização agora, com as permissões da pessoa agora. */
export const accessOf = ({ role, tenantName, permissions, setting }: LiveAuthority): ToolAccess => ({
  role,
  tenantName,
  permissions,
  // Fase de consulta: escrita (AC4), configuração e exclusão (AC5) não abrem, diga o teto o que disser.
  locks: { write: false, configure: false, delete: false },
  sets: ["basico", ...allowedSets(setting)],
});

const principalOf = ({ userId, tenantId }: TurnAuthority, threadId: string): ToolPrincipal => ({
  via: "assistant",
  viaId: threadId,
  // A pessoa e a organização, nunca a conversa: conversa nova zeraria os limites.
  budgetKey: `user:${userId}:${tenantId}`,
  userId,
  scope: "tenant",
  tenantId,
  app: "Assistente",
});

/** As áreas em que esta pessoa tem ao menos uma ferramenta. */
export const areasOf = (setting: AiSettingRow, permissions: readonly string[]): AiToolSet[] => {
  const tools = selectTools(TOOLS, accessOf({ role: "", tenantName: "", permissions, setting }));
  return allowedSets(setting).filter((area) => tools.some(({ set }) => set === area));
};

export type TurnTools = Required<Pick<TurnPlan, "tools" | "stopWhen" | "stillAllowed">> & {
  areas: AiToolSet[];
  areaLabels: string[];
};

/** `null`: o que autoriza o turno já não vale. */
export async function turnTools(
  authority: TurnAuthority,
  threadId: string,
): Promise<TurnTools | null> {
  const live = await liveAuthority(authority);
  if (!live) return null;

  const principal = principalOf(authority, threadId);
  // Só as de organização: as da plataforma nunca entram aqui (`selectTools`, escopo `tenant`).
  const selected = selectTools(TOOLS, accessOf(live), "tenant");

  /** Perder qualquer coisa que o turno já tinha o encerra: o que foi lido está no contexto do modelo. */
  const current = async () => {
    const now = await liveAuthority(authority);
    const access = now && accessOf(now);
    return access && selectTools(selected, access).length === selected.length ? access : null;
  };
  const areas = areasOf(live.setting, live.permissions);

  return {
    areas,
    areaLabels: ["Dados gerais da organização", ...areas.map((area) => AI_SET_LABELS[area])],
    tools: toAiSdkTools(selected, {
      maxCalls: MAX_TOOL_CALLS,
      maxOutputBytes: MAX_TOOL_OUTPUT_BYTES,
      env: async () => {
        const access = await current();
        return access && { principal, access };
      },
    }),
    stopWhen: toolStops(MAX_TOOL_CALLS),
    stillAllowed: async () => (await current()) !== null,
  };
}
