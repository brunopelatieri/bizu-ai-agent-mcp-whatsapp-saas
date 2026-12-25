import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";
import { installJobs } from "@/jobs/setup";
import { getEnv } from "@/lib/env";

/**
 * `node build/server/index.js --migrate`: aplica `drizzle/*.sql` e instala a fila com `DIRECT_URL`
 * (bizu_owner), só com dependências de runtime. É o `npm run db:migrate && npm run jobs:install` da
 * imagem de produção, que não leva drizzle-kit nem tsx. Quem o chama é `docker-entrypoint.sh`.
 */

// Fixo: a trava só serializa quem usa o mesmo número.
const ADVISORY_LOCK_ID = 4_243_200;

export async function runMigrations(migrationsFolder = "./drizzle") {
  // Uma conexão só, porque a trava é da sessão. O migrator não serializa execuções concorrentes:
  // sem ela, dois contêineres subindo juntos aplicariam a mesma migration. Fechar a conexão a solta.
  const client = postgres(getEnv().DIRECT_URL, { max: 1, onnotice: () => {} });
  try {
    await client`select pg_advisory_lock(${ADVISORY_LOCK_ID})`;
    await migrate(drizzle(client), { migrationsFolder });
    return await installJobs();
  } finally {
    await client.end({ timeout: 5 });
  }
}
