import { and, asc, eq, ne } from "drizzle-orm";
import { logError } from "@/api/log";
import { type Tx, withTenant } from "@/db/rls";
import { aiProviderKey, organization } from "@/db/schema";
import type { AiProviderKeyRow } from "@/db/schema/ai";
import type { AiKeyOrigin, AiProviderKeyStatus } from "@/lib/ai/constants";
import type { AiProviderModule } from "@/lib/ai/types";
import { type AuditEntry, auditInTransaction } from "@/lib/audit";
import { currentKeyRing, decryptSecret, encryptSecret } from "@/lib/crypto/secrets";
import { getEnv } from "@/lib/env";
import { notFound, TenantRuleError } from "@/lib/tenant/errors";

/**
 * Único arquivo que lê chave de provedor. Fora daqui a chave só existe dentro de `AiKey`: `JSON`,
 * `console` e o log não a mostram, e quem a abre é `run.ts`, na hora de criar o modelo. A chave da
 * plataforma vem do ambiente; a da organização, de `ai_provider_key`, que só este arquivo lê e escreve
 * (a exclusão da organização, em `src/lib/lgpd/ai-data.ts`, apaga).
 */
export type AiKey = {
  readonly origin: AiKeyOrigin;
  readonly provider: string;
  /** Só na chave da organização: a linha que o turno leu, para `markKeyInvalid`. */
  readonly row?: Pick<AiProviderKeyRow, "id" | "tenantId" | "updatedAt">;
  reveal(): string;
};

const sealed = (
  origin: AiKeyOrigin,
  provider: string,
  secret: string,
  row?: AiKey["row"],
): AiKey => ({
  origin,
  provider,
  ...(row && { row }),
  reveal: () => secret,
});

/** A chave da plataforma do provedor, ou `null` se a variável está vazia. */
export function platformKey(provider: Pick<AiProviderModule, "id" | "envKey">): AiKey | null {
  const secret = getEnv()[provider.envKey];

  return secret ? sealed("platform", provider.id, secret) : null;
}

export type TenantKeyState =
  | { status: "absent" }
  | { status: "active"; key: AiKey }
  | { status: "invalid" };

/** A cifra vale para esta organização e este provedor: copiada para outra linha, não decifra. */
const aadOf = (tenantId: string, provider: string) => `ai:${tenantId}:${provider}`;

/** O que a linha guarda da chave: a cifra e os quatro últimos caracteres, para a tela. */
export function sealTenantKey(tenantId: string, provider: string, secret: string) {
  const ring = currentKeyRing();

  return {
    encryptedSecret: encryptSecret(secret, aadOf(tenantId, provider), ring),
    keyVersion: ring.version,
    last4: secret.slice(-4),
  };
}

const openRow = ({ tenantId, provider, encryptedSecret }: AiProviderKeyRow) =>
  decryptSecret(encryptedSecret, aadOf(tenantId, provider));

/**
 * Da linha ao estado da chave. A que não decifra é `invalid`, nunca `absent`: ausente cairia na chave
 * da plataforma, que pagaria o uso de quem escolheu pagar o próprio. O banco não muda: se a causa é a
 * variável de cifra errada, corrigi-la devolve a chave.
 */
export function keyStateOf(row: AiProviderKeyRow | undefined): TenantKeyState {
  if (!row) return { status: "absent" };
  if (row.status !== "active") return { status: "invalid" };

  try {
    const { id, tenantId, updatedAt, provider } = row;
    return { status: "active", key: sealed("tenant", provider, openRow(row), { id, tenantId, updatedAt }) };
  } catch {
    logError("Chave de IA da organização não decifra", new Error(`provedor ${row.provider}`));
    return { status: "invalid" };
  }
}

const rowOf = (tenantId: string, provider: string) =>
  and(eq(aiProviderKey.tenantId, tenantId), eq(aiProviderKey.provider, provider));

/** A chave própria da organização para um provedor. Recusada **nunca** cai para a da plataforma. */
export async function tenantKey(tenantId: string, provider: string): Promise<TenantKeyState> {
  const [row] = await withTenant(tenantId, (tx) =>
    tx.select().from(aiProviderKey).where(rowOf(tenantId, provider)),
  );

  return keyStateOf(row);
}

export type TenantKeySummary = {
  provider: string;
  last4: string;
  status: AiProviderKeyStatus;
  validatedAt: Date | null;
  invalidAt: Date | null;
};

/** As chaves da organização, sem o segredo. A que não decifra aparece como `invalid`. */
export async function listTenantKeys(tenantId: string): Promise<TenantKeySummary[]> {
  const rows = await withTenant(tenantId, (tx) =>
    tx
      .select()
      .from(aiProviderKey)
      .where(eq(aiProviderKey.tenantId, tenantId))
      .orderBy(asc(aiProviderKey.provider)),
  );

  return rows.map((row) => ({
    provider: row.provider,
    last4: row.last4,
    status: keyStateOf(row).status === "active" ? "active" : "invalid",
    validatedAt: row.validatedAt,
    invalidAt: row.invalidAt,
  }));
}

type By = { actor: { id: string }; ip?: string };

/** Só o provedor: nem a chave, nem parte dela, vai para a auditoria. */
const auditOf = (tenantId: string, provider: string, id: string): Omit<AuditEntry, "actor"> => ({
  tenantId,
  target: { type: "ai_provider_key", id },
  metadata: { provider },
});

/**
 * Testa a chave no provedor e só então grava, no lugar da anterior se havia. A que o provedor recusa, ou
 * que não deu para testar, não é gravada: a existente fica como estava.
 */
export async function saveTenantKey(
  tenantId: string,
  provider: Pick<AiProviderModule, "id" | "validateKey">,
  secret: string,
  { actor, ip }: By,
) {
  const check = await provider.validateKey(secret).catch(() => "unavailable" as const);
  if (check === "invalid") {
    throw new TenantRuleError(422, "AI_KEY_REFUSED", "O provedor recusou esta chave. Confira e tente de novo.");
  }
  if (check !== "ok") {
    throw new TenantRuleError(
      502,
      "AI_KEY_UNCHECKED",
      "Não foi possível testar a chave agora, e ela não foi gravada. Tente de novo.",
    );
  }

  const now = new Date();
  const values = {
    ...sealTenantKey(tenantId, provider.id, secret),
    status: "active" as const,
    validatedAt: now,
    invalidAt: null,
    createdBy: actor.id,
    updatedAt: now,
  };

  await withTenant(tenantId, async (tx) => {
    // O teste levou segundos, e a organização pode ter sido excluída nesse meio. A linha dela fica
    // (anonimizada), então a chave estrangeira não barraria, e a chave sobraria sem ninguém para apagar.
    const [tenant] = await tx
      .select({ status: organization.status })
      .from(organization)
      .where(eq(organization.id, tenantId))
      .for("share");
    if (tenant?.status !== "active") throw notFound("Organização não encontrada.");

    const [row] = await tx
      .insert(aiProviderKey)
      .values({ tenantId, provider: provider.id, ...values })
      .onConflictDoUpdate({ target: [aiProviderKey.tenantId, aiProviderKey.provider], set: values })
      .returning({ id: aiProviderKey.id });
    if (!row) throw new Error("Chave de IA não gravada.");

    await auditInTransaction(tx, "ai.key_saved", { ...auditOf(tenantId, provider.id, row.id), actor, ip });
  });
}

/** Sem chave própria, a organização volta à chave e à cota da plataforma. */
export async function removeTenantKey(tenantId: string, provider: string, { actor, ip }: By) {
  await withTenant(tenantId, async (tx) => {
    const [row] = await tx
      .delete(aiProviderKey)
      .where(rowOf(tenantId, provider))
      .returning({ id: aiProviderKey.id });
    if (!row) throw notFound("Chave não encontrada.");

    await auditInTransaction(tx, "ai.key_removed", { ...auditOf(tenantId, provider, row.id), actor, ip });
  });
}

/**
 * O provedor recusou a chave no turno, e o teste dela confirmou. Só marca a linha que o turno leu: um
 * turno antigo não invalida a chave que o owner acabou de trocar. A da plataforma não tem linha.
 */
export async function markKeyInvalid({ row, provider }: AiKey) {
  if (!row) return;

  await withTenant(row.tenantId, async (tx) => {
    const now = new Date();
    const [marked] = await tx
      .update(aiProviderKey)
      .set({ status: "invalid", invalidAt: now, updatedAt: now })
      .where(
        and(
          eq(aiProviderKey.id, row.id),
          eq(aiProviderKey.tenantId, row.tenantId),
          eq(aiProviderKey.status, "active"),
          eq(aiProviderKey.updatedAt, row.updatedAt),
        ),
      )
      .returning({ id: aiProviderKey.id });
    if (!marked) return;

    await auditInTransaction(tx, "ai.key_invalidated", {
      ...auditOf(row.tenantId, provider, marked.id),
      actor: { type: "system", id: null },
    });
  });
}

/**
 * Recifra o que não está na chave atual. Roda dentro da transação de `rotateCredentials()`
 * (`src/lib/tenant/credentials.ts`): uma linha ilegível desfaz tudo. `updatedAt` fica como estava,
 * porque é a mesma chave; a trava impede gravar por cima da que o owner esteja trocando.
 */
export async function rotateTenantKeys(tx: Tx) {
  const rows = await tx
    .select()
    .from(aiProviderKey)
    .where(ne(aiProviderKey.keyVersion, currentKeyRing().version))
    .for("update");

  for (const row of rows) {
    await tx
      .update(aiProviderKey)
      .set({ ...sealTenantKey(row.tenantId, row.provider, openRow(row)), updatedAt: row.updatedAt })
      .where(eq(aiProviderKey.id, row.id));
  }

  return rows.length;
}
