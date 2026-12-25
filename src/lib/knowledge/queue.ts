import { logError } from "@/api/log";
import { getBoss } from "@/jobs/boss";
import { type KnowledgeIngestJob, QUEUE } from "@/jobs/queues";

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
