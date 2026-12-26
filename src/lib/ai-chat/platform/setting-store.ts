import { eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { type Tx, withPlatformData } from "@/db/rls";
import { platformSetting } from "@/db/schema";
import { identityRequired, termsRequired } from "@/lib/ai-chat/settings-store";
import { PLATFORM_TERMS_VERSION } from "@/lib/ai-chat/terms";
import { AiError } from "@/lib/ai/errors";
import { auditInTransaction } from "@/lib/audit";
import type { AuthUser } from "@/lib/auth/types";
import { AI_CHAT_SETTING_KEY } from "@/lib/lgpd/ai-data";
import type { ConfirmIdentityInput } from "@/lib/schemas/lgpd";
import type { UpdateAdminChat } from "@/lib/schemas/ai-chat";

/**
 * O interruptor do assistente da administração e o aceite do termo: uma linha de `platform_setting`,
 * fora de `SETTING_KEYS`, porque ligar pede senha e termo e `PATCH /api/admin/settings` não pede.
 */

export type AdminChatSetting = {
  adminEnabled: boolean;
  termsVersion: string | null;
  acceptedBy: string | null;
  acceptedAt: string | null;
};

const OFF: AdminChatSetting = {
  adminEnabled: false,
  termsVersion: null,
  acceptedBy: null,
  acceptedAt: null,
};

const text = (value: unknown) => (typeof value === "string" ? value : null);

/** Só `true` liga: valor ausente ou de outro formato é desligado. */
function parse(value: unknown): AdminChatSetting {
  if (typeof value !== "object" || value === null) return OFF;
  const { adminEnabled, termsVersion, acceptedBy, acceptedAt } = value as Record<string, unknown>;

  return {
    adminEnabled: adminEnabled === true,
    termsVersion: text(termsVersion),
    acceptedBy: text(acceptedBy),
    acceptedAt: text(acceptedAt),
  };
}

export async function readAdminChat(
  db: Tx | ReturnType<typeof getDb> = getDb(),
): Promise<AdminChatSetting> {
  const [row] = await db
    .select({ value: platformSetting.value })
    .from(platformSetting)
    .where(eq(platformSetting.key, AI_CHAT_SETTING_KEY));

  return parse(row?.value);
}

/** Ligado **e** com o termo vigente: texto novo desliga até alguém aceitar de novo. */
export const adminChatIsOn = ({ adminEnabled, termsVersion }: AdminChatSetting) =>
  adminEnabled && termsVersion === PLATFORM_TERMS_VERSION;

export async function assertAdminChatOn() {
  if (!adminChatIsOn(await readAdminChat())) throw new AiError("AI_DISABLED");
}

/**
 * Só o proprietário, com o 2FA ligado, com qualquer `NODE_ENV`, e nunca em nome de outra pessoa. É o que
 * a rota, o turno em curso e `/api/me` conferem.
 */
export const mayUseAdminChat = ({
  platformRole,
  twoFactorEnabled,
  impersonatedBy,
}: Pick<AuthUser, "platformRole" | "twoFactorEnabled" | "impersonatedBy">) =>
  platformRole === "platform_owner" && twoFactorEnabled && impersonatedBy === null;

type Actor = { id: string; ip?: string };

export async function updateAdminChat(
  { enabled, acceptTerms, identity }: UpdateAdminChat,
  actor: Actor,
  /** Lança se a senha ou o código não conferirem. Só roda ao ligar. */
  confirm: (identity: ConfirmIdentityInput) => Promise<void>,
) {
  // Fora da transação: conferir a senha é lento de propósito e usa outra conexão do pool.
  if (enabled) {
    if (adminChatIsOn(await readAdminChat())) return;
    if (acceptTerms !== PLATFORM_TERMS_VERSION) throw termsRequired();
    if (!identity) throw identityRequired();
    await confirm(identity);
  }

  await withPlatformData(async (tx) => {
    // Um de cada vez: ligar e desligar juntos não gravam um por cima do que o outro leu.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('ai.platform_chat', 0))`);
    const before = await readAdminChat(tx);
    if (!enabled && !before.adminEnabled) return;

    const value: AdminChatSetting = enabled
      ? {
          adminEnabled: true,
          termsVersion: PLATFORM_TERMS_VERSION,
          acceptedBy: actor.id,
          acceptedAt: new Date().toISOString(),
        }
      : { ...before, adminEnabled: false };
    const row = { value, updatedBy: actor.id, updatedAt: new Date() };
    await tx
      .insert(platformSetting)
      .values({ key: AI_CHAT_SETTING_KEY, ...row })
      .onConflictDoUpdate({ target: platformSetting.key, set: row });

    const entry = {
      actor: { type: "platform" as const, id: actor.id },
      target: { type: "settings", id: "platform" },
      ip: actor.ip,
    };
    if (enabled) {
      await auditInTransaction(tx, "ai.terms_accepted", {
        ...entry,
        metadata: { version: PLATFORM_TERMS_VERSION },
      });
    }
    await auditInTransaction(tx, "ai.platform_setting_updated", { ...entry, metadata: { enabled } });
  });
}
