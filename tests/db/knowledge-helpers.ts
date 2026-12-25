import { randomUUID } from "node:crypto";
import type postgres from "postgres";
import { eq } from "drizzle-orm";
import { withPlatformData, withTenant } from "@/db/rls";
import { aiModel, knowledgeBase, knowledgeChunk, knowledgeDocument } from "@/db/schema";
import { resetCatalogCache } from "@/lib/ai/catalog";
import { createPlanRow, ensureSubscription } from "./billing-helpers";
import { createTenant, createUser } from "./tenant-helpers";
import { TEST_MODEL } from "./ai-helpers";

/** Apoio dos testes da base de conhecimento. */

/** Modelo de vetores no catálogo, do provedor de mentira `alfa`. */
export async function embeddingModel(values: Partial<typeof aiModel.$inferInsert> = {}) {
  const modelId = `${TEST_MODEL}${randomUUID()}`;
  const [row] = await withPlatformData((tx) =>
    tx
      .insert(aiModel)
      .values({
        provider: "alfa",
        kind: "embedding",
        modelId,
        label: "Vetores de teste",
        capabilities: [],
        contextTokens: 8_000,
        maxOutputTokens: 0,
        dimensions: 1536,
        inputUsdPerMtok: "0.020000",
        outputUsdPerMtok: "0",
        ...values,
      })
      .returning(),
  );
  resetCatalogCache();
  if (!row) throw new Error("modelo não criado");

  return { id: row.id, ref: `alfa:${modelId}` };
}

/** Uma organização com a feature `knowledge` e os limites pedidos. */
export async function knowledgeTenant(
  owner: postgres.Sql,
  { bases = 3, documents = 20, features = ["knowledge"] as string[], status = "active" } = {},
) {
  const user = await createUser(owner);
  const tenant = await createTenant(user);
  const plan = await createPlanRow(owner, {
    isFree: false,
    limits: { knowledge_bases: bases, knowledge_documents: documents, storage_mb: 100 },
    features,
  });
  await ensureSubscription(owner, tenant.id, plan.id, status);
  const [row] = await owner<{ id: string }[]>`select id from "user" where email = ${user.email}`;

  return { user, tenantId: tenant.id, actor: { userId: row?.id ?? "" } };
}

export const documentOf = async (tenantId: string, id: string) => {
  const [row] = await withTenant(tenantId, (tx) =>
    tx.select().from(knowledgeDocument).where(eq(knowledgeDocument.id, id)),
  );
  return row;
};

export const baseOf = async (tenantId: string, id: string) => {
  const [row] = await withTenant(tenantId, (tx) =>
    tx.select().from(knowledgeBase).where(eq(knowledgeBase.id, id)),
  );
  return row;
};

export const chunksOf = (tenantId: string, documentId: string) =>
  withTenant(tenantId, (tx) =>
    tx
      .select()
      .from(knowledgeChunk)
      .where(eq(knowledgeChunk.documentId, documentId))
      .orderBy(knowledgeChunk.seq),
  );
