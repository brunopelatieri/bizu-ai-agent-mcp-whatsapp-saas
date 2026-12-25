import { registerQueues, registerSchedules } from "@/jobs";
import { createBoss } from "@/jobs/boss";

/** Cria ou atualiza o schema `pgboss`, as filas e os crons com `DIRECT_URL`. Idempotente. */
export async function installJobs() {
  const boss = createBoss("installer");
  try {
    await boss.start();
    await registerQueues(boss);
    await registerSchedules(boss);
    return await boss.schemaVersion();
  } finally {
    await boss.stop({ graceful: true, timeout: 10_000 });
  }
}
