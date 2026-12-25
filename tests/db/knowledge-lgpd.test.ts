import { eq } from "drizzle-orm";
import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { withPlatformScope } from "@/db/rls";
import { file, knowledgeBase, knowledgeChunk, knowledgeDocument } from "@/db/schema";
import { setAiProvidersForTests } from "@/lib/ai/registry";
import { fakeEmbeddingProvider } from "@/lib/ai/testing";
import { createBase } from "@/lib/knowledge/base-store";
import { confirmPii, createFileDocument, createTextDocument } from "@/lib/knowledge/document-store";
import { ingestDocument } from "@/lib/knowledge/ingest";
import { executeDeletion } from "@/lib/lgpd/deletion";
import { buildExportFiles } from "@/lib/lgpd/export";
import { clearAi, currentDefaultModel, overrideEnv } from "./ai-helpers";
import { cleanUpBilling } from "./billing-helpers";
import { embeddingModel, knowledgeTenant } from "./knowledge-helpers";
import { cleanUp, connectOwner } from "./tenant-helpers";

/** Exportação e exclusão alcançam a base de conhecimento, mesmo com o módulo desligado. */

vi.mock("@/lib/knowledge/queue", () => ({ enqueueIngest: vi.fn(async () => {}) }));

describe("base de conhecimento: LGPD", () => {
  let owner: postgres.Sql;
  let previousDefault: string | null;
  let modelRef: string;
  const restores: Array<() => void> = [];

  beforeAll(async () => {
    owner = connectOwner();
    previousDefault = await currentDefaultModel();
    restores.push(overrideEnv({ AI_OPENROUTER_API_KEY: "chave-de-teste" }));
    setAiProvidersForTests([fakeEmbeddingProvider({}, "alfa")]);
    modelRef = (await embeddingModel()).ref;
  });

  afterAll(async () => {
    setAiProvidersForTests(undefined);
    for (const restore of restores.reverse()) restore();
    await clearAi(previousDefault);
    await cleanUpBilling(owner);
    await cleanUp(owner);
    await owner.end();
  });

  async function seed() {
    const context = await knowledgeTenant(owner);
    const { tenantId, actor } = context;
    const base = await createBase(
      tenantId,
      { name: "Políticas", description: "d", audience: "internal", embeddingModelRef: modelRef },
      actor,
    );
    const typed = await createTextDocument(
      tenantId,
      base.id,
      { title: "Digitado", text: "Fale com a@b.com." },
      actor,
    );
    const sent = await createFileDocument(
      tenantId,
      base.id,
      { title: "Tabela", name: "precos.csv", mime: "text/csv", content: Buffer.from("a;b\n1;2\n") },
      actor,
    );
    await ingestDocument({ tenantId, documentId: typed.id });
    await ingestDocument({ tenantId, documentId: sent.id });
    await confirmPii(tenantId, typed.id, actor);

    return { ...context, baseId: base.id, typed: typed.id, sent: sent.id };
  }

  const remaining = (tenantId: string) =>
    withPlatformScope("teste", async (tx) => ({
      bases: (await tx.select().from(knowledgeBase).where(eq(knowledgeBase.tenantId, tenantId))).length,
      documents: await tx
        .select()
        .from(knowledgeDocument)
        .where(eq(knowledgeDocument.tenantId, tenantId)),
      chunks: (await tx.select().from(knowledgeChunk).where(eq(knowledgeChunk.tenantId, tenantId))).length,
      files: (await tx.select().from(file).where(eq(file.tenantId, tenantId))).length,
    }));

  async function runDeletion(type: "user" | "tenant", subjectId: string, requestedBy: string) {
    const [row] = await owner.begin(async (tx) => {
      await tx`select set_config('app.bypass_tenant', 'on', true)`;
      return tx<{ id: string }[]>`
        insert into deletion_request (subject_type, subject_id, tenant_id, requested_by, scheduled_for, origin)
        values (${type}, ${subjectId}, ${type === "tenant" ? subjectId : null}, ${requestedBy}, now() - interval '1 minute', 'platform')
        returning id
      `;
    });
    return executeDeletion(row?.id ?? "");
  }

  it("o zip do proprietário leva bases, documentos e originais, sem vetores", async () => {
    const context = await seed();
    const restore = overrideEnv({ KNOWLEDGE_ENABLED: false });

    const files = await buildExportFiles({ type: "user", id: context.actor.userId });
    restore();

    const index = files.find((entry) => /^conhecimento-[^/]+\.json$/.test(entry.name));
    const data = JSON.parse(index?.data.toString() ?? "null") as Array<{
      nome: string;
      documentos: Array<{ titulo: string; texto?: string; arquivo?: string }>;
    }>;
    expect(data).toEqual([
      expect.objectContaining({
        nome: "Políticas",
        documentos: expect.arrayContaining([
          expect.objectContaining({ titulo: "Digitado", texto: "Fale com a@b.com." }),
          expect.objectContaining({ titulo: "Tabela", arquivo: expect.stringContaining("precos.csv") }),
        ]),
      }),
    ]);
    const original = files.find((entry) => entry.name.endsWith("precos.csv"));
    expect(original?.data.toString()).toBe("a;b\n1;2\n");
    expect(index?.data.toString()).not.toContain("embedding");
  });

  it("excluir a pessoa só tira a autoria dela", async () => {
    const context = await seed();
    // Uma segunda dona, para a exclusão da pessoa não ficar sem proprietário.
    const other = await knowledgeTenant(owner);
    await owner`insert into member (organization_id, user_id, role) values (${context.tenantId}, ${other.actor.userId}, 'owner')`;

    expect(await runDeletion("user", context.actor.userId, context.actor.userId)).toBe("executed");

    const left = await remaining(context.tenantId);
    expect(left.documents).toHaveLength(2);
    expect(left.documents.every((row) => row.createdBy === null && row.piiConfirmedBy === null)).toBe(true);
  });

  it("excluir a organização apaga bases, documentos, trechos e arquivos, com o módulo desligado", async () => {
    const context = await seed();
    const restore = overrideEnv({ KNOWLEDGE_ENABLED: false });

    expect(await runDeletion("tenant", context.tenantId, context.actor.userId)).toBe("executed");
    restore();

    expect(await remaining(context.tenantId)).toEqual({ bases: 0, documents: [], chunks: 0, files: 0 });
  });
});
