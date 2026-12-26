import type { ToolPrincipal } from "@/lib/auth/principal";
import type { ToolCallRecord } from "@/lib/tools/call-store";
import type { ConfirmationStore } from "@/lib/tools/confirmation";
import { runTool, type ToolEnv } from "@/lib/tools/registry";
import { TOOL_SETS } from "@/lib/tools/sets";
import type { DefinedTool, ToolAccess } from "@/lib/tools/types";

/** Só para testes: uma API de mentira, sem banco, para provar uma ferramenta de cada vez. */

export type FakeAnswer = { status?: number; body?: unknown; headers?: Record<string, string> };
export type FakeCall = { method: string; path: string; query: Record<string, string>; body: unknown };

const TENANT = "11111111-1111-4111-8111-111111111111";
const PERSON = "22222222-2222-4222-8222-222222222222";

export const testPrincipal = (changes: Partial<ToolPrincipal> = {}): ToolPrincipal => ({
  via: "mcp",
  viaId: "33333333-3333-4333-8333-333333333333",
  budgetKey: `teste:${crypto.randomUUID()}`,
  userId: PERSON,
  scope: "tenant",
  tenantId: TENANT,
  app: "Claude",
  ...changes,
});

/** Tudo liberado; estreite o que o teste prova. */
export const testAccess = (changes: Partial<ToolAccess> = {}): ToolAccess => ({
  role: "owner",
  tenantName: "Clínica Teste",
  permissions: [],
  locks: { write: true, configure: true, delete: true },
  sets: TOOL_SETS,
  ...changes,
});

type FakeConfirmation = Parameters<ConfirmationStore["open"]>[0] & {
  id: string;
  status: "pending" | "executing" | "executed" | "failed";
  outcomeCode: string | null;
  expiresAt: Date;
};

/** A loja em memória, com a mesma regra do `WHERE` de `confirmation-store.ts` (provada em `tests/db/`). */
export function memoryConfirmations() {
  const rows: FakeConfirmation[] = [];
  const store: ConfirmationStore = {
    async open(pending, ttlMinutes) {
      const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
      rows.push({ ...pending, id: crypto.randomUUID(), status: "pending", outcomeCode: null, expiresAt });
      return { expiresAt };
    },
    async consume(match) {
      const row = rows.find(
        (item) =>
          item.status === "pending" &&
          item.expiresAt.getTime() > Date.now() &&
          Object.entries(match).every(([key, value]) => item[key as keyof typeof match] === value),
      );
      if (!row) return null;
      row.status = "executing";
      return row.id;
    },
    async settle({ id, status, outcomeCode }) {
      const row = rows.find((item) => item.id === id);
      if (row) Object.assign(row, { status, outcomeCode });
    },
  };
  return { rows, store };
}

/**
 * `answers`: `"GET /api/tags"` → resposta. Rota sem resposta lança: a ferramenta chamou o que o teste
 * não esperava.
 */
export async function runForTest(
  tool: DefinedTool,
  args: unknown,
  {
    answers = {},
    principal,
    access,
    timeoutMs,
    onRequest,
    confirmations = memoryConfirmations(),
    ...env
  }: {
    answers?: Record<string, FakeAnswer | ((call: FakeCall) => FakeAnswer | Promise<FakeAnswer>)>;
    principal?: Partial<ToolPrincipal>;
    access?: Partial<ToolAccess>;
    timeoutMs?: number;
    onRequest?: (request: Request) => void;
    /** Para a segunda chamada achar o código da primeira. */
    confirmations?: ReturnType<typeof memoryConfirmations>;
  } & Pick<ToolEnv, "budget" | "writeBudget"> = {},
) {
  const calls: FakeCall[] = [];
  const records: ToolCallRecord[] = [];
  const audits: { action: string; metadata: unknown; origin?: unknown }[] = [];

  const outcome = await runTool(
    tool,
    args,
    { principal: testPrincipal(principal), access: testAccess(access), ...env },
    {
      timeoutMs,
      origin: "http://localhost",
      confirmations: confirmations.store,
      record: async (record) => void records.push(record),
      audit: async (action, entry) =>
        void audits.push({ action, metadata: entry.metadata, origin: entry.origin }),
      fetch: async (request) => {
        onRequest?.(request);
        const url = new URL(request.url);
        const text = await request.text();
        const call: FakeCall = {
          method: request.method,
          path: url.pathname,
          query: Object.fromEntries(url.searchParams),
          body: text ? JSON.parse(text) : undefined,
        };
        calls.push(call);
        const answer = answers[`${call.method} ${call.path}`];
        if (!answer) throw new Error(`Sem resposta de teste para ${call.method} ${call.path}`);
        const { status = 200, body = {}, headers } = typeof answer === "function" ? await answer(call) : answer;
        return new Response(typeof body === "string" ? body : JSON.stringify(body), {
          status,
          headers: { "content-type": "application/json", ...headers },
        });
      },
    },
  );
  return { outcome, calls, records, audits, confirmations };
}
