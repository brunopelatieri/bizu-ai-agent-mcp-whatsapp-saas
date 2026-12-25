import { and, eq, inArray } from "drizzle-orm";
import { type Tx, withTenant } from "@/db/rls";
import { file } from "@/db/schema";
import { AI_ATTACHMENT_OWNER, type FileRecord } from "@/lib/files";
import { notFound } from "@/lib/tenant/errors";

/**
 * Os arquivos `ai_message` de uma pessoa. O dono vai em todo `where`: o RLS só separa organizações, e o
 * anexo é da pessoa. `owners` são os donos que a conversa em questão pode ter (`attachmentOwners`).
 */

type Person = { tenantId: string; userId: string };

export const ATTACHMENT_NOT_FOUND = "Arquivo não encontrado.";

const theirs = ({ tenantId, userId }: Person, ids: string[], owners: string[]) =>
  and(
    eq(file.tenantId, tenantId),
    eq(file.createdBy, userId),
    eq(file.ownerType, AI_ATTACHMENT_OWNER),
    inArray(file.id, ids),
    inArray(file.ownerId, owners),
  );

/** Na ordem pedida; o que não é da pessoa nem da conversa fica de fora. */
export async function findAttachments(
  person: Person,
  ids: string[],
  owners: string[],
): Promise<FileRecord[]> {
  if (ids.length === 0 || owners.length === 0) return [];
  const rows = await withTenant(person.tenantId, (tx) =>
    tx.select().from(file).where(theirs(person, ids, owners)),
  );

  return ids.flatMap((id) => rows.find((row) => row.id === id) ?? []);
}

/**
 * Na mesma transação que grava a pergunta: trava os anexos e passa para a mensagem os que ainda eram só
 * da conversa. A trava é o que impede a poda de levar um arquivo que acabou de ser usado. O que já é de
 * uma mensagem anterior da conversa (tentar de novo) continua com ela.
 */
export async function claimAttachments(
  tx: Tx,
  person: Person,
  { ids, owners, threadId, messageId }: {
    ids: string[];
    owners: string[];
    threadId: string;
    messageId: string;
  },
) {
  const locked = await tx
    .select({ id: file.id })
    .from(file)
    .where(theirs(person, ids, owners))
    .for("update");
  // Sumiu entre a conferência e a gravação: nada é gravado.
  if (locked.length !== ids.length) throw notFound(ATTACHMENT_NOT_FOUND);

  await tx
    .update(file)
    .set({ ownerId: messageId })
    .where(theirs(person, ids, [threadId]));
}
