import { sql } from "drizzle-orm";
import { getDb } from "@/db";

/**
 * A base de conhecimento precisa da extensão `vector` no banco (`KNOWLEDGE_ENABLED=true`). Quem a cria
 * é o superusuário (`docker/postgres/init.sql`): o papel do app não consegue.
 */

export const VECTOR_EXTENSION_MESSAGE = `KNOWLEDGE_ENABLED=true e o banco não tem a extensão "vector".
Como superusuário do Postgres, no banco da aplicação: CREATE EXTENSION vector;
A imagem de docker/postgres já traz a extensão (docs/context/infra-deploy.md). Sem ela, desligue
KNOWLEDGE_ENABLED.`;

async function readExtension() {
  const rows = await getDb().execute(sql`select 1 from pg_extension where extname = 'vector'`);

  return rows.length > 0;
}

/** Lança quando não dá para perguntar (banco fora): quem chama decide. */
export async function vectorExtensionMissing(
  enabled: boolean,
  read: () => Promise<boolean> = readExtension,
) {
  return enabled && !(await read());
}
