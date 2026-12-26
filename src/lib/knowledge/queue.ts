import { logError } from "@/api/log";
import { getBoss } from "@/jobs/boss";
import { type KnowledgeIngestJob, type KnowledgeReindexJob, QUEUE } from "@/jobs/queues";

/**
 * Põe o documento na fila, **depois** do `COMMIT` dele. A fila é `exclusive` por documento. Falha só
 * vai ao log: o documento fica `pending` e a varredura (`knowledge.sweep`) o recolhe.
 */
export async function enqueueIngest(tenantId: string, documentId: string) {
  try {
    const boss = await getBoss();
    const job: KnowledgeIngestJob = { tenantId, documentId };
    await boss.send(QUEUE.knowledgeIngest, job, { singletonKey: documentId });
  } catch (error) {
    logError("Falha ao enfileirar documento da base", error);
  }
}

/**
 * A troca de modelo de uma base, **depois** do `COMMIT` dela. A fila é `exclusive` por base. Falha só
 * vai ao log: a base fica `reindexing` e a varredura a recolhe.
 */
export async function enqueueReindex(tenantId: string, baseId: string) {
  try {
    const boss = await getBoss();
    const job: KnowledgeReindexJob = { tenantId, baseId };
    await boss.send(QUEUE.knowledgeReindex, job, { singletonKey: baseId });
  } catch (error) {
    logError("Falha ao enfileirar a troca de modelo da base", error);
  }
}
