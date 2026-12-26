import type { JobWithMetadata } from "pg-boss";
import type { KnowledgeIngestJob, KnowledgeReindexJob } from "@/jobs/queues";
import { ingestDocument, sweepPending } from "@/lib/knowledge/ingest";
import { reindexBase, sweepReindexing } from "@/lib/knowledge/reindex";

/** `knowledge.ingest`: um documento por job. Na última tentativa o documento fica `failed`. */
export async function handleKnowledgeIngest(jobs: JobWithMetadata<KnowledgeIngestJob>[]) {
  for (const job of jobs) {
    await ingestDocument(job.data, { lastAttempt: job.retryCount >= job.retryLimit });
  }
}

/** `knowledge.reindex`: uma base por job. Na última tentativa a troca é desfeita. */
export async function handleKnowledgeReindex(jobs: JobWithMetadata<KnowledgeReindexJob>[]) {
  for (const job of jobs) {
    await reindexBase(job.data, { lastAttempt: job.retryCount >= job.retryLimit });
  }
}

/** `knowledge.sweep` (cron): devolve à fila o documento e a troca de modelo parados. */
export async function handleKnowledgeSweep() {
  await sweepPending();
  await sweepReindexing();
}
