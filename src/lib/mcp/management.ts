import { and, asc, count, desc, eq, ilike, type SQL, sql } from "drizzle-orm";
import { getDb } from "@/db";
import { type Tx, withPlatformScope, withTenant } from "@/db/rls";
import { mcpConnection, mcpTenantSetting, oauthClient, organization, user } from "@/db/schema";
import { mcpTenantToolSets } from "@/db/schema/mcp";
import { escapeLike } from "@/lib/admin/tenants";
import { auditInTransaction } from "@/lib/audit";
import { revokeConnections, revokeConnectionsInTransaction } from "@/lib/auth/mcp-connections";
import { MCP_FEATURE } from "@/lib/billing/constants";
import { hasFeature } from "@/lib/billing/features";
import { getEnv } from "@/lib/env";
import { declaredName, isDocumentClient, MCP_SCOPES, resource } from "@/lib/mcp/config";
import { effectiveAccess, PERSONAL_DATA_SETS } from "@/lib/mcp/sets";
import { MCP_TERMS_VERSION, mcpTerms } from "@/lib/mcp/terms";
import {
  type AdminAssistantsView,
  ASSISTANT_PAGE_SIZE,
  ASSISTANT_SET_LABELS,
  type AssistantConnection,
  type AssistantPage,
  type AssistantSetOption,
  type AssistantSettingsInput,
  type AssistantSettingsView,
  type AssistantTerms,
  type MyAssistants,
  type TeamAssistantConnection,
} from "@/lib/schemas/assistants";
import { notFound, TenantRuleError } from "@/lib/tenant/errors";

/**
 * Quem vê, muda e revoga: a pessoa (as próprias, na organização aberta), o owner (as da organização e o
 * teto dela) e o proprietário da plataforma (uma conexão). Aqui não há permissão: a rota já conferiu.
 */

type Setting = typeof mcpTenantSetting.$inferSelect;
type Connection = typeof mcpConnection.$inferSelect;
type Actor = { userId: string; ip: string | null };

export const setOptions = (): AssistantSetOption[] =>
  mcpTenantToolSets.map((id) => ({
    id,
    label: ASSISTANT_SET_LABELS[id],
    personalData: PERSONAL_DATA_SETS.includes(id),
  }));

export const termsView = (): AssistantTerms => ({
  version: mcpTerms.version,
  title: mcpTerms.title,
  paragraphs: [...mcpTerms.paragraphs],
});

const OFF = {
  enabled: false,
  writeEnabled: false,
  deleteEnabled: false,
  sets: [] as string[],
  personalDataEnabled: false,
};

async function readSetting(tx: Tx, tenantId: string): Promise<Setting | undefined> {
  const [row] = await tx
    .select()
    .from(mcpTenantSetting)
    .where(eq(mcpTenantSetting.tenantId, tenantId));
  return row;
}

/** O que a conexão alcança agora. O escopo do token não fica na conexão: aqui conta o teto. */
function connectionView(row: Connection, ceiling: Setting | null | undefined): AssistantConnection {
  return {
    id: row.id,
    appName: row.appName,
    appHost: new URL(row.appOrigin).host,
    ...effectiveAccess(row, ceiling ?? OFF, MCP_SCOPES),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

const activeIn = (tenantId: string) =>
  and(eq(mcpConnection.tenantId, tenantId), eq(mcpConnection.status, "active"));

export async function listMyConnections(userId: string, tenantId: string): Promise<MyAssistants> {
  const { setting, rows } = await withTenant(tenantId, async (tx) => ({
    setting: await readSetting(tx, tenantId),
    rows: await tx
      .select()
      .from(mcpConnection)
      .where(and(activeIn(tenantId), eq(mcpConnection.userId, userId)))
      .orderBy(desc(mcpConnection.createdAt)),
  }));
  const inPlan = await hasFeature(tenantId, MCP_FEATURE);

  return {
    address: resource(),
    status: !inPlan ? "plan" : setting?.enabled ? "on" : "off",
    items: rows.map((row) => connectionView(row, setting)),
  };
}

export function listTeamConnections(
  tenantId: string,
  page: number,
): Promise<AssistantPage<TeamAssistantConnection>> {
  return withTenant(tenantId, async (tx) => {
    const setting = await readSetting(tx, tenantId);
    const rows = await tx
      .select({ connection: mcpConnection, personName: user.name })
      .from(mcpConnection)
      .innerJoin(user, eq(user.id, mcpConnection.userId))
      .where(activeIn(tenantId))
      .orderBy(desc(mcpConnection.createdAt), desc(mcpConnection.id))
      .limit(ASSISTANT_PAGE_SIZE)
      .offset((page - 1) * ASSISTANT_PAGE_SIZE);
    const [total] = await tx.select({ value: count() }).from(mcpConnection).where(activeIn(tenantId));

    return {
      items: rows.map(({ connection, personName }) => ({
        ...connectionView(connection, setting),
        personName,
      })),
      total: total?.value ?? 0,
      page,
      pageSize: ASSISTANT_PAGE_SIZE,
    };
  });
}

const missing = () => notFound("Conexão não encontrada.");

/** A própria, na organização aberta. A de outra pessoa ou organização é "não existe". */
export async function revokeOwnConnection(tenantId: string, id: string, actor: Actor) {
  const revoked = await withTenant(tenantId, (tx) =>
    revokeConnectionsInTransaction(
      tx,
      { id, tenantId, userId: actor.userId },
      { reason: "user", by: actor.userId, ip: actor.ip },
    ),
  );
  if (revoked === 0) throw missing();
}

export async function revokeTeamConnection(tenantId: string, id: string, actor: Actor) {
  const revoked = await withTenant(tenantId, (tx) =>
    revokeConnectionsInTransaction(
      tx,
      { id, tenantId },
      { reason: "owner", by: actor.userId, ip: actor.ip },
    ),
  );
  if (revoked === 0) throw missing();
}

export async function revokeAsPlatform(id: string, actor: Actor) {
  const revoked = await revokeConnections(
    { id },
    { reason: "platform", by: actor.userId, actorType: "platform", ip: actor.ip },
  );
  if (revoked === 0) throw missing();
}

const toSettings = (row: Setting | undefined): AssistantSettingsView["settings"] => ({
  enabled: row?.enabled ?? false,
  writeEnabled: row?.writeEnabled ?? false,
  deleteEnabled: row?.deleteEnabled ?? false,
  sets: (row?.sets ?? []) as AssistantSettingsView["settings"]["sets"],
  personalDataEnabled: row?.personalDataEnabled ?? false,
  termsVersion: row?.termsVersion ?? null,
  termsAcceptedAt: row?.termsAcceptedAt?.toISOString() ?? null,
});

export async function readSettingsView(tenantId: string): Promise<AssistantSettingsView> {
  const row = await withTenant(tenantId, (tx) => readSetting(tx, tenantId));

  return {
    settings: toSettings(row),
    terms: termsView(),
    sets: setOptions(),
    planAllows: await hasFeature(tenantId, MCP_FEATURE),
  };
}

type Current = AssistantSettingsView["settings"];

/** Algo passa a ser permitido que não era. Exige o recurso no plano; reduzir e desligar, nunca. */
const widens = (current: Current, next: AssistantSettingsInput) =>
  (next.enabled && !current.enabled) ||
  (next.writeEnabled && !current.writeEnabled) ||
  (next.deleteEnabled && !current.deleteEnabled) ||
  (next.personalDataEnabled && !current.personalDataEnabled) ||
  next.sets.some((set) => !current.sets.includes(set));

/** Ligar, liberar dado de cliente e o pedido de exclusão pedem a senha. */
const needsIdentity = (current: Current, next: AssistantSettingsInput) =>
  (next.enabled && !current.enabled) ||
  (next.personalDataEnabled && !current.personalDataEnabled) ||
  (next.deleteEnabled && !current.deleteEnabled);

const identityRequired = () =>
  new TenantRuleError(403, "IDENTITY_REQUIRED", "Confirme sua senha para ligar ou liberar.");

export async function updateSettings(
  tenantId: string,
  input: AssistantSettingsInput,
  actor: Actor,
  /** Lança se a senha ou o código não conferirem. Só roda quando a mudança pede. */
  confirm: (identity: NonNullable<AssistantSettingsInput["identity"]>) => Promise<void>,
): Promise<AssistantSettingsView> {
  if (!input.personalDataEnabled && input.sets.some((set) => PERSONAL_DATA_SETS.includes(set))) {
    throw new TenantRuleError(
      400,
      "ASSISTANT_SETS_NEED_PERSONAL_DATA",
      "Libere os dados de clientes para marcar essas áreas.",
    );
  }
  const accepting = input.termsVersion !== undefined;
  if (accepting && input.termsVersion !== MCP_TERMS_VERSION) {
    throw new TenantRuleError(409, "TERMS_OUTDATED", "O termo mudou. Leia e aceite de novo.");
  }

  const before = toSettings(await withTenant(tenantId, (tx) => readSetting(tx, tenantId)));
  if (widens(before, input) && !(await hasFeature(tenantId, MCP_FEATURE))) {
    throw new TenantRuleError(
      403,
      "FEATURE_NOT_IN_PLAN",
      "Seu plano não inclui assistentes conectados.",
    );
  }
  if (input.enabled && !accepting && before.termsVersion !== MCP_TERMS_VERSION) {
    throw new TenantRuleError(400, "ASSISTANT_TERMS_REQUIRED", "Aceite o termo para ligar.");
  }
  // Fora da transação: conferir a senha é lento de propósito e usa outra conexão do pool.
  const confirmed = needsIdentity(before, input);
  if (confirmed) {
    if (!input.identity) throw identityRequired();
    await confirm(input.identity);
  }

  await withTenant(tenantId, async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`mcp.settings:${tenantId}`}, 0))`,
    );
    const row = await readSetting(tx, tenantId);
    // Outra pessoa desligou no meio: a mudança virou "ligar", e sem senha não passa.
    if (!confirmed && needsIdentity(toSettings(row), input)) throw identityRequired();

    const values = {
      enabled: input.enabled,
      writeEnabled: input.writeEnabled,
      deleteEnabled: input.deleteEnabled,
      sets: input.sets,
      personalDataEnabled: input.personalDataEnabled,
      updatedBy: actor.userId,
      updatedAt: new Date(),
      ...(accepting && {
        termsVersion: MCP_TERMS_VERSION,
        termsAcceptedBy: actor.userId,
        termsAcceptedAt: new Date(),
      }),
    };
    // Sem `on conflict`: o `check` do termo olharia a linha proposta antes de achar a que já existe.
    if (row) {
      await tx.update(mcpTenantSetting).set(values).where(eq(mcpTenantSetting.tenantId, tenantId));
    } else {
      await tx.insert(mcpTenantSetting).values({ tenantId, ...values });
    }
    if (!input.enabled) {
      await revokeConnectionsInTransaction(
        tx,
        { tenantId },
        { reason: "owner", by: actor.userId, ip: actor.ip },
      );
    }

    const entry = {
      actor: { id: actor.userId },
      tenantId,
      target: { type: "organization", id: tenantId },
      ip: actor.ip,
    };
    if (accepting) {
      await auditInTransaction(tx, "mcp.terms_accepted", {
        ...entry,
        metadata: { version: MCP_TERMS_VERSION },
      });
    }
    await auditInTransaction(tx, "mcp.setting_updated", {
      ...entry,
      metadata: {
        enabled: input.enabled,
        write: input.writeEnabled,
        delete: input.deleteEnabled,
        personalData: input.personalDataEnabled,
        sets: input.sets.join(","),
      },
    });
  });

  return readSettingsView(tenantId);
}

const APPS_LIMIT = 100;

/** Os aplicativos que já pediram autorização nesta instalação. O nome é declarado por eles. */
async function knownApps(): Promise<AdminAssistantsView["apps"]> {
  const rows = await getDb()
    .select({
      name: oauthClient.name,
      clientId: oauthClient.clientId,
      redirectUris: oauthClient.redirectUris,
      disabled: oauthClient.disabled,
    })
    .from(oauthClient)
    .orderBy(asc(oauthClient.name))
    .limit(APPS_LIMIT);

  return rows.map(({ name, clientId, redirectUris, disabled }) => {
    const address = isDocumentClient(clientId) ? clientId : (redirectUris?.[0] ?? "");
    const host = URL.canParse(address) ? new URL(address).host : "";
    return { name: declaredName(name) || host, host, disabled: disabled === true };
  });
}

export async function readAdminView(
  page: number,
  q?: string,
): Promise<Omit<AdminAssistantsView, "platform">> {
  const where: SQL | undefined = and(
    eq(mcpConnection.status, "active"),
    q ? ilike(organization.name, `%${escapeLike(q)}%`) : undefined,
  );
  const { rows, total } = await withPlatformScope("admin: conexões de assistentes", async (tx) => {
    const found = await tx
      .select({
        connection: mcpConnection,
        setting: mcpTenantSetting,
        tenantName: organization.name,
        personName: user.name,
      })
      .from(mcpConnection)
      .innerJoin(organization, eq(organization.id, mcpConnection.tenantId))
      .innerJoin(user, eq(user.id, mcpConnection.userId))
      .leftJoin(mcpTenantSetting, eq(mcpTenantSetting.tenantId, mcpConnection.tenantId))
      .where(where)
      .orderBy(asc(organization.name), desc(mcpConnection.createdAt), desc(mcpConnection.id))
      .limit(ASSISTANT_PAGE_SIZE)
      .offset((page - 1) * ASSISTANT_PAGE_SIZE);
    const [all] = await tx
      .select({ value: count() })
      .from(mcpConnection)
      .innerJoin(organization, eq(organization.id, mcpConnection.tenantId))
      .where(where);
    return { rows: found, total: all?.value ?? 0 };
  });
  const { MCP_ALLOWED_CLIENTS: allowedClients, MCP_DCR_ORIGINS: dcrOrigins } = getEnv();

  return {
    installation: { allowedClients: [...allowedClients], dcrOrigins: [...dcrOrigins] },
    apps: await knownApps(),
    items: rows.map(({ connection, setting, tenantName, personName }) => ({
      ...connectionView(connection, setting),
      tenantId: connection.tenantId ?? "",
      tenantName,
      personName,
    })),
    total,
    page,
    pageSize: ASSISTANT_PAGE_SIZE,
  };
}
