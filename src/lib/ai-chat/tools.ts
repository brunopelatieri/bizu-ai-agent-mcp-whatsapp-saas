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
  // Escrita, só com o interruptor do owner, e cada uma espera o clique. Exclusão é da fase AC5.
  locks: { write: setting.writeEnabled, configure: false, delete: false },
  sets: ["basico", ...allowedSets(setting)],
});

export const principalOf = ({ userId, tenantId }: TurnAuthority, threadId: string): ToolPrincipal => ({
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

/**
 * As ferramentas cujo cartão a pessoa ainda pode ver: as que ela alcança agora, com a escrita ligada ou não.
 * O resumo traz dado de cliente e de conversa.
 */
export function cardTools(setting: AiSettingRow, permissions: readonly string[]): ReadonlySet<string> {
  const access = accessOf({ role: "", tenantName: "", permissions, setting });
  const tools = selectTools(TOOLS, { ...access, locks: { ...access.locks, write: true } });
  return new Set(tools.filter(({ category }) => category !== "read").map(({ name }) => name));
}

/** O que elas leem muda de dono: a conversa passa para outro atendente entre uma pergunta e outra. */
export const INBOX_TOOLS = TOOLS.filter(({ set }) => set === "atendimento").map(({ name }) => name);

export type BoundTools = Required<Pick<TurnPlan, "tools" | "stopWhen" | "stillAllowed">>;

/**
 * As ferramentas de um acesso, presas a quem o autoriza: `current` relê tudo antes de cada passo e de
 * cada chamada. `null`: o que autoriza o turno já não vale.
 */
export async function bindTools(
  principal: ToolPrincipal,
  current: () => Promise<ToolAccess | null>,
): Promise<BoundTools | null> {
  const access = await current();
  if (!access) return null;

  // O escopo é o do principal: ferramenta da plataforma nunca entra num turno de organização, nem o
  // contrário.
  const { scope } = principal;
  const selected = selectTools(TOOLS, access, scope);

  /** Perder qualquer coisa que o turno já tinha o encerra: o que foi lido está no contexto do modelo. */
  const recheck = async () => {
    const now = await current();
    return now && selectTools(selected, now, scope).length === selected.length ? now : null;
  };

  return {
    tools: toAiSdkTools(selected, {
      maxCalls: MAX_TOOL_CALLS,
      maxOutputBytes: MAX_TOOL_OUTPUT_BYTES,
      env: async () => {
        const now = await recheck();
        return now && { principal, access: now };
      },
    }),
    stopWhen: toolStops(MAX_TOOL_CALLS),
    stillAllowed: async () => (await recheck()) !== null,
  };
}

export type TurnTools = BoundTools & {
  areas: AiToolSet[];
  areaLabels: string[];
  /** Há ao menos uma escrita neste turno. */
  writes: boolean;
};

/** `null`: o que autoriza o turno já não vale. */
export async function turnTools(
  authority: TurnAuthority,
  threadId: string,
): Promise<TurnTools | null> {
  const live = await liveAuthority(authority);
  if (!live) return null;

  const bound = await bindTools(principalOf(authority, threadId), async () => {
    const now = await liveAuthority(authority);
    return now && accessOf(now);
  });
  if (!bound) return null;

  const areas = areasOf(live.setting, live.permissions);

  return {
    ...bound,
    writes: selectTools(TOOLS, accessOf(live)).some(({ category }) => category === "write"),
    areas,
    areaLabels: ["Dados gerais da organização", ...areas.map((area) => AI_SET_LABELS[area])],
  };
}
