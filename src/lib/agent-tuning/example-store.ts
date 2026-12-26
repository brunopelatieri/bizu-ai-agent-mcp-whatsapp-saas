import { and, asc, count, desc, eq, sql } from "drizzle-orm";
import { type Tx, withTenant } from "@/db/rls";
import { agentExample, user } from "@/db/schema";
import type { AgentExampleRow } from "@/db/schema/agents";
import { assertOwnAgent } from "@/lib/agents/agent-store";
import { AGENT_EXAMPLE_LIMITS } from "@/lib/agents/limits";
import type { AgentExampleSource } from "@/lib/constants/agent-examples";
import { findCredentials, findPersonalData, type PersonalDataKind } from "@/lib/privacy/patterns";
import type { AgentExampleList, AgentExampleView, ExampleBody } from "@/lib/schemas/agent-tuning";
import { notFound, TenantRuleError } from "@/lib/tenant/errors";
import { charactersOf, contentHash, type ExampleText, pickExamples } from "./examples";

/**
 * **Único** leitor e escritor de `agent_example` (a LGPD lê e apaga direto). Toda escrita trava a linha do
 * agente antes: a ordem dos aprovados e o teto por agente não admitem duas ao mesmo tempo.
 *
 * Só o aprovado vai ao modelo, e o que foi aprovado é o texto que a pessoa leu: mudar o texto devolve o
 * exemplo a rascunho.
 */

export type ExampleActor = { userId: string };

const EXAMPLE_NOT_FOUND = () => notFound("Exemplo não encontrado.");
const conflict = (code: string, message: string) => new TenantRuleError(409, code, message);

export function assertNoCredentials({ input, output }: ExampleText) {
  if (findCredentials(input).length === 0 && findCredentials(output).length === 0) return;

  throw new TenantRuleError(
    400,
    "AGENT_EXAMPLE_CREDENTIAL",
    "O texto parece ter uma senha, um token ou uma chave. Tire antes de salvar: o exemplo vai ao provedor de IA.",
  );
}

const flagsOf = ({ input, output }: ExampleText): PersonalDataKind[] => [
  ...new Set(findPersonalData(`${input}\n${output}`).map(({ kind }) => kind)),
];

const rowsOf = (tenantId: string, agentId: string) =>
  and(eq(agentExample.tenantId, tenantId), eq(agentExample.agentId, agentId));

const one = (tenantId: string, agentId: string, id: string) =>
  and(rowsOf(tenantId, agentId), eq(agentExample.id, id));

async function find(tx: Tx, tenantId: string, agentId: string, id: string) {
  const [row] = await tx.select().from(agentExample).where(one(tenantId, agentId, id));
  if (!row) throw EXAMPLE_NOT_FOUND();

  return row;
}

/** Uma escrita por vez em cada agente, e só em agente da organização. */
const writing = <T>(tenantId: string, agentId: string, work: (tx: Tx) => Promise<T>) =>
  withTenant(tenantId, async (tx) => {
    await assertOwnAgent(tx, tenantId, agentId, { lock: true });
    return work(tx);
  });

/** Os aprovados do agente, na ordem. É o que o bloco de exemplos lê. */
export function approvedExamples(tenantId: string, agentId: string): Promise<AgentExampleRow[]> {
  return withTenant(tenantId, (tx) =>
    tx
      .select()
      .from(agentExample)
      .where(and(rowsOf(tenantId, agentId), eq(agentExample.status, "approved")))
      .orderBy(asc(agentExample.position), asc(agentExample.createdAt), asc(agentExample.id)),
  );
}

export async function listExamples(tenantId: string, agentId: string): Promise<AgentExampleList> {
  const rows = await withTenant(tenantId, async (tx) => {
    await assertOwnAgent(tx, tenantId, agentId);

    return tx
      .select({ example: agentExample, approvedByName: user.name })
      .from(agentExample)
      .leftJoin(user, eq(user.id, agentExample.approvedBy))
      .where(rowsOf(tenantId, agentId))
      .orderBy(
        sql`case ${agentExample.status} when 'approved' then 0 when 'draft' then 1 else 2 end`,
        asc(agentExample.position),
        desc(agentExample.createdAt),
        desc(agentExample.id),
      );
  });
  const picked = pickExamples(rows.map(({ example }) => example));
  const inPrompt = new Set(picked.map(({ id }) => id));

  return {
    examples: rows.map(
      ({ example, approvedByName }): AgentExampleView => ({
        id: example.id,
        input: example.input,
        output: example.output,
        source: example.source,
        status: example.status,
        piiFlags: example.piiFlags as PersonalDataKind[],
        contentHash: contentHash(example),
        inPrompt: inPrompt.has(example.id),
        approvedByName,
        approvedAt: example.approvedAt?.toISOString() ?? null,
        createdAt: example.createdAt.toISOString(),
      }),
    ),
    prompt: { count: picked.length, characters: charactersOf(picked) },
  };
}

async function assertRoom(tx: Tx, tenantId: string, agentId: string, adding: number) {
  const [row] = await tx
    .select({ total: count() })
    .from(agentExample)
    .where(rowsOf(tenantId, agentId));
  if ((row?.total ?? 0) + adding > AGENT_EXAMPLE_LIMITS.perAgent) {
    throw conflict(
      "AGENT_EXAMPLE_LIMIT",
      `Cada agente guarda até ${AGENT_EXAMPLE_LIMITS.perAgent} exemplos. Exclua os que não usa.`,
    );
  }
}

type NewExample = ExampleBody & { source: AgentExampleSource; sourceRunId?: string };

/** Todo exemplo nasce rascunho: só entra nas instruções depois de aprovado. */
export async function addExamples(
  tenantId: string,
  agentId: string,
  examples: readonly NewExample[],
  actor: ExampleActor,
): Promise<string[]> {
  for (const example of examples) assertNoCredentials(example);
  return writing(tenantId, agentId, async (tx) => {
    // Depois de conferir o agente: arquivo sem linha boa num agente alheio continua 404.
    if (examples.length === 0) return [];

    await assertRoom(tx, tenantId, agentId, examples.length);
    const rows = await tx
      .insert(agentExample)
      .values(
        examples.map(({ input, output, source, sourceRunId }) => ({
          tenantId,
          agentId,
          input,
          output,
          source,
          sourceRunId,
          piiFlags: flagsOf({ input, output }),
          createdBy: actor.userId,
          // `now()` é o mesmo no comando inteiro: as linhas de um arquivo perderiam a ordem.
          createdAt: sql`clock_timestamp()`,
        })),
      )
      .returning({ id: agentExample.id });

    return rows.map(({ id }) => id);
  });
}

const notApproved = {
  position: null,
  approvedBy: null,
  approvedAt: null,
} as const;

/** Texto novo ainda não foi aprovado por ninguém: volta a rascunho. */
export async function updateExample(
  tenantId: string,
  agentId: string,
  id: string,
  body: ExampleBody,
) {
  assertNoCredentials(body);
  await writing(tenantId, agentId, async (tx) => {
    const current = await find(tx, tenantId, agentId, id);
    if (current.input === body.input && current.output === body.output) return;

    await tx
      .update(agentExample)
      .set({ ...body, piiFlags: flagsOf(body), status: "draft", ...notApproved })
      .where(one(tenantId, agentId, id));
  });
}

export async function approveExample(
  tenantId: string,
  agentId: string,
  id: string,
  read: string,
  actor: ExampleActor,
) {
  await writing(tenantId, agentId, async (tx) => {
    const current = await find(tx, tenantId, agentId, id);
    if (contentHash(current) !== read) {
      throw conflict(
        "AGENT_EXAMPLE_CHANGED",
        "O exemplo mudou desde que você o leu. Leia de novo antes de aprovar.",
      );
    }
    if (current.status === "approved") return;

    const [last] = await tx
      .select({ position: sql<number>`coalesce(max(${agentExample.position}), 0)::int` })
      .from(agentExample)
      .where(rowsOf(tenantId, agentId));
    await tx
      .update(agentExample)
      .set({
        status: "approved",
        position: (last?.position ?? 0) + 1,
        approvedBy: actor.userId,
        approvedAt: sql`now()`,
      })
      .where(one(tenantId, agentId, id));
  });
}

export async function archiveExample(tenantId: string, agentId: string, id: string) {
  await writing(tenantId, agentId, async (tx) => {
    await find(tx, tenantId, agentId, id);
    await tx
      .update(agentExample)
      .set({ status: "archived", ...notApproved })
      .where(one(tenantId, agentId, id));
  });
}

export async function deleteExample(tenantId: string, agentId: string, id: string) {
  await writing(tenantId, agentId, async (tx) => {
    await find(tx, tenantId, agentId, id);
    await tx.delete(agentExample).where(one(tenantId, agentId, id));
  });
}

/** A ordem vale para os aprovados, e o pedido traz todos eles: nem um a mais, nem um a menos. */
export async function orderExamples(tenantId: string, agentId: string, ids: readonly string[]) {
  await writing(tenantId, agentId, async (tx) => {
    const approved = await tx
      .select({ id: agentExample.id })
      .from(agentExample)
      .where(and(rowsOf(tenantId, agentId), eq(agentExample.status, "approved")));
    const current = new Set(approved.map((row) => row.id));
    if (current.size !== ids.length || ids.some((id) => !current.has(id))) {
      throw conflict(
        "AGENT_EXAMPLE_ORDER_STALE",
        "Os exemplos aprovados mudaram. Recarregue e ordene de novo.",
      );
    }

    for (const [index, id] of ids.entries()) {
      await tx
        .update(agentExample)
        .set({ position: index + 1 })
        .where(one(tenantId, agentId, id));
    }
  });
}
