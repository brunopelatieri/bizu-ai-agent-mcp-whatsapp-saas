import { eq, inArray, sql } from "drizzle-orm";
import type { getDb } from "@/db";
import type { Tx } from "@/db/rls";
import { platformSetting } from "@/db/schema";

/**
 * As travas da conexão da plataforma (`docs/context/tech/31-mcp.md`, "Conexão da plataforma"), em um
 * lugar só: a tela de autorização, o aceite, a ativação e cada pedido usam as mesmas. Folha: não importe daqui as
 * guardas nem `auth/server`.
 */

/** Fora de `SETTING_KEYS`: `PATCH /api/admin/settings` não as grava, porque ligar pede senha e termo. */
export const PLATFORM_KEYS = {
  enabled: "mcp_platform_enabled",
  terms: "mcp_platform_terms_version",
} as const;

type Db = Tx | ReturnType<typeof getDb>;

/** Só o proprietário, com o 2FA ligado, com qualquer `NODE_ENV`. */
export const maySeePlatform = (person: { platformRole: string; twoFactorEnabled: boolean }) =>
  person.platformRole === "platform_owner" && person.twoFactorEnabled;

/**
 * Ligar, desligar, autorizar e ativar passam um de cada vez: sem isso, uma autorização começada antes de
 * desligar poderia nascer depois da revogação. Tome antes de travar qualquer linha de `mcp_connection`.
 */
export const lockPlatform = (tx: Tx) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('mcp.platform', 0))`);

/** O Postgres compara: lido aqui, o texto JSON `"true"` passaria duas vezes pelo `JSON.parse` e viraria `true`. */
const isTrue = sql<boolean>`${platformSetting.value} = 'true'::jsonb`;

/** Ausente ou com qualquer valor que não seja `true`: desligada. */
export async function platformEnabled(db: Db) {
  const [row] = await db
    .select({ on: isTrue })
    .from(platformSetting)
    .where(eq(platformSetting.key, PLATFORM_KEYS.enabled));

  return row?.on === true;
}

export async function readPlatformSetting(db: Db) {
  const rows = await db
    .select({
      key: platformSetting.key,
      value: platformSetting.value,
      on: isTrue,
      updatedAt: platformSetting.updatedAt,
    })
    .from(platformSetting)
    .where(inArray(platformSetting.key, Object.values(PLATFORM_KEYS)));
  const of = (key: string) => rows.find((row) => row.key === key);
  const terms = of(PLATFORM_KEYS.terms);

  return {
    enabled: of(PLATFORM_KEYS.enabled)?.on === true,
    termsVersion: typeof terms?.value === "string" ? terms.value : null,
    // A linha do termo só é gravada no aceite: a data e a autoria dela são as do aceite.
    termsAcceptedAt: terms?.updatedAt.toISOString() ?? null,
  };
}
