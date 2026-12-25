import type { JobWithMetadata } from "pg-boss";
import type { KnowledgeIngestJob } from "@/jobs/queues";
import { ingestDocument, sweepPending } from "@/lib/knowledge/ingest";

/** `knowledge.ingest`: um documento por job. Na última tentativa o documento fica `failed`. */
export async function handleKnowledgeIngest(jobs: JobWithMetadata<KnowledgeIngestJob>[]) {
  for (const job of jobs) {
    await ingestDocument(job.data, { lastAttempt: job.retryCount >= job.retryLimit });
  }
}

/** `knowledge.sweep` (cron): devolve à fila o documento parado. */
export async function handleKnowledgeSweep() {
  await sweepPending();
}
