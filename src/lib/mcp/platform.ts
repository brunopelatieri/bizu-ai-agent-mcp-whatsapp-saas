import { and, desc, eq, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { type Tx, withPlatformData } from "@/db/rls";
import { mcpConnection, platformSetting } from "@/db/schema";
import { MCP_PLATFORM_TOOL_SET } from "@/db/schema/mcp";
import { auditInTransaction } from "@/lib/audit";
import { revokeConnectionsInTransaction } from "@/lib/auth/mcp-connections";
import type { AuthUser } from "@/lib/auth/types";
import { resource } from "@/lib/mcp/config";
import {
  maySeePlatform,
  PLATFORM_KEYS,
  platformEnabled,
  readPlatformSetting,
} from "@/lib/mcp/platform-access";
import { MCP_PLATFORM_TERMS_VERSION, platformTerms } from "@/lib/mcp/terms";
import type {
  AssistantTerms,
  PlatformAssistantsInput,
  PlatformAssistantsView,
} from "@/lib/schemas/assistants";
import { TenantRuleError } from "@/lib/tenant/errors";

/**
 * A conexão da plataforma: o interruptor, o termo e o nascimento dela. Só consulta, sem organização e
 * sem plano. As permissões são das rotas; as travas, de `platform-access.ts`.
 */

type Actor = { userId: string; ip: string | null };

export const platformTermsView = (): AssistantTerms => ({
  version: platformTerms.version,
  title: platformTerms.title,
  paragraphs: [...platformTerms.paragraphs],
});

/** A pessoa pode conectar a plataforma agora? É o que faz a opção aparecer na tela de autorização. */
export const canConnectPlatform = async (person: AuthUser) =>
  maySeePlatform(person) && (await platformEnabled(getDb()));

/**
 * Ligar, desligar e autorizar passam um de cada vez: sem isso, uma autorização começada antes de
 * desligar poderia nascer depois da revogação.
 */
const lock = (tx: Tx) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('mcp.platform', 0))`);

/** `pending`, como a de organização. `null`: desligaram no meio. */
export function createPlatformPending(
  userId: string,
  app: { clientId: string; origin: string; name: string },
) {
  return withPlatformData(async (tx) => {
    await lock(tx);
    if (!(await platformEnabled(tx))) return null;

    const [row] = await tx
      .insert(mcpConnection)
      .values({
        scope: "platform",
        tenantId: null,
        userId,
        clientId: app.clientId,
        appName: app.name,
        appOrigin: app.origin,
        writeEnabled: false,
        deleteEnabled: false,
        sets: [MCP_PLATFORM_TOOL_SET],
        termsVersion: MCP_PLATFORM_TERMS_VERSION,
        termsAcceptedAt: new Date(),
      })
      .returning({ id: mcpConnection.id });
    if (!row) throw new Error("Conexão não gravada.");
    return row.id;
  });
}

export async function readPlatformView(person: AuthUser): Promise<PlatformAssistantsView> {
  const { setting, rows } = await withPlatformData(async (tx) => ({
    setting: await readPlatformSetting(tx),
    rows: await tx
      .select()
      .from(mcpConnection)
      .where(
        and(
          eq(mcpConnection.scope, "platform"),
          eq(mcpConnection.userId, person.id),
          eq(mcpConnection.status, "active"),
        ),
      )
      .orderBy(desc(mcpConnection.createdAt)),
  }));

  return {
    ...setting,
    terms: platformTermsView(),
    address: resource(),
    twoFactorEnabled: person.twoFactorEnabled,
    items: rows.map((row) => ({
      id: row.id,
      appName: row.appName,
      appHost: new URL(row.appOrigin).host,
      canWrite: false,
      canRequestDelete: false,
      sets: [MCP_PLATFORM_TOOL_SET],
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    })),
  };
}

const identityRequired = () =>
  new TenantRuleError(403, "IDENTITY_REQUIRED", "Confirme sua senha para ligar.");

async function put(tx: Tx, key: string, value: string | boolean, updatedBy: string) {
  const row = { value, updatedBy, updatedAt: new Date() };
  await tx
    .insert(platformSetting)
    .values({ key, ...row })
    .onConflictDoUpdate({ target: platformSetting.key, set: row });
}

export async function updatePlatformSetting(
  input: PlatformAssistantsInput,
  actor: Actor,
  /** Lança se a senha ou o código não conferirem. Só roda ao ligar. */
  confirm: (identity: NonNullable<PlatformAssistantsInput["identity"]>) => Promise<void>,
) {
  const accepting = input.termsVersion !== undefined;
  if (accepting && input.termsVersion !== MCP_PLATFORM_TERMS_VERSION) {
    throw new TenantRuleError(409, "TERMS_OUTDATED", "O termo mudou. Leia e aceite de novo.");
  }

  const before = await readPlatformSetting(getDb());
  if (input.enabled && !accepting && before.termsVersion !== MCP_PLATFORM_TERMS_VERSION) {
    throw new TenantRuleError(400, "ASSISTANT_TERMS_REQUIRED", "Aceite o termo para ligar.");
  }
  // Fora da transação: conferir a senha é lento de propósito e usa outra conexão do pool.
  const confirmed = input.enabled && !before.enabled;
  if (confirmed) {
    if (!input.identity) throw identityRequired();
    await confirm(input.identity);
  }

  await withPlatformData(async (tx) => {
    await lock(tx);
    // Outra pessoa desligou no meio: a mudança virou "ligar", e sem senha não passa.
    if (input.enabled && !confirmed && !(await platformEnabled(tx))) throw identityRequired();

    const entry = {
      actor: { type: "platform" as const, id: actor.userId },
      target: { type: "settings", id: "platform" },
      ip: actor.ip,
    };
    if (accepting) {
      await put(tx, PLATFORM_KEYS.terms, MCP_PLATFORM_TERMS_VERSION, actor.userId);
      await auditInTransaction(tx, "mcp.terms_accepted", {
        ...entry,
        metadata: { version: MCP_PLATFORM_TERMS_VERSION },
      });
    }
    await put(tx, PLATFORM_KEYS.enabled, input.enabled, actor.userId);
    if (!input.enabled) {
      await revokeConnectionsInTransaction(
        tx,
        { scope: "platform" },
        { reason: "platform", by: actor.userId, actorType: "platform", ip: actor.ip },
      );
    }
    await auditInTransaction(tx, "mcp.platform_setting_updated", {
      ...entry,
      metadata: { enabled: input.enabled },
    });
  });
}
