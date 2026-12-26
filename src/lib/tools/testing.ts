import type { ToolPrincipal } from "@/lib/auth/principal";
import type { Approval, ApprovalStore } from "@/lib/tools/approval";
import type { ToolCallRecord } from "@/lib/tools/call-store";
import type { ClickMatch, ConfirmationStore } from "@/lib/tools/confirmation";
import { type ClickResult, confirmByClick, runTool, type ToolDeps, type ToolEnv } from "@/lib/tools/registry";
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
  status: "pending" | "executing" | "executed" | "failed" | "refused" | "expired";
  outcomeCode: string | null;
  expiresAt: Date;
};

/** A loja em memória, com a mesma regra do `WHERE` de `confirmation-store.ts` (provada em `tests/db/`). */
export function memoryConfirmations() {
  const rows: FakeConfirmation[] = [];
  const find = (match: ClickMatch) =>
    rows.find((item) =>
      Object.entries(match).every(([key, value]) => item[key as keyof typeof match] === value),
    );
  const store: ConfirmationStore = {
    async open(pending, ttlMinutes) {
      const expiresAt = new Date(Date.now() + ttlMinutes * 60_000);
      const id = crypto.randomUUID();
      rows.push({ ...pending, id, status: "pending", outcomeCode: null, expiresAt });
      return { id, expiresAt };
    },
    async claim(match) {
      const row = find(match);
      if (row?.status !== "pending" || row.expiresAt.getTime() <= Date.now()) return null;
      row.status = "executing";
      return { argumentsHash: row.argumentsHash };
    },
    async close(match) {
      const row = find(match);
      if (!row) return { status: "expired", outcomeCode: null };
      if (row.status === "pending") {
        row.status = row.expiresAt.getTime() > Date.now() ? "refused" : "expired";
      }
      const { status, outcomeCode } = row;
      return { status: status === "executing" ? "unknown" : status, outcomeCode };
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

type FakeApproval = Omit<Approval, "overdue" | "resting"> &
  Parameters<ApprovalStore["open"]>[0] & { decidedAt: Date | null };

const REST_MS = 10 * 60_000;

/** A loja em memória, com a mesma regra de `approval-store.ts` (provada em `tests/db/approval.test.ts`). */
export function memoryApprovals() {
  const rows: FakeApproval[] = [];
  const view = (row: FakeApproval): Approval => ({
    ...row,
    overdue: row.expiresAt.getTime() <= Date.now(),
    resting: (row.decidedAt ?? row.expiresAt).getTime() > Date.now() - REST_MS,
  });
  const same = (row: FakeApproval, match: object) =>
    Object.entries(match).every(([key, value]) => row[key as keyof FakeApproval] === value);
  const waits = (row: FakeApproval) => row.status === "pending" && row.expiresAt.getTime() > Date.now();

  const store: ApprovalStore = {
    async latest(key) {
      const row = rows.filter((item) => same(item, key)).at(-1);
      return row ? view(row) : null;
    },
    async open({ stateHash, targetType, ...key }, { ttlMinutes, maxPending }) {
      const equal = rows.find((row) => waits(row) && same(row, { ...key, stateHash }));
      if (equal) return view(equal);
      for (const row of rows) if (row.status === "pending" && same(row, key)) row.status = "expired";
      const { tenantId, via, viaId, userId } = key;
      const budget = via === "mcp" ? { tenantId, via, viaId } : { tenantId, via, userId };
      if (rows.filter((row) => waits(row) && same(row, budget)).length >= maxPending) return null;
      const row: FakeApproval = {
        ...key,
        stateHash,
        targetType,
        id: crypto.randomUUID(),
        status: "pending",
        outcomeCode: null,
        createdAt: new Date(),
        decidedAt: null,
        expiresAt: new Date(Date.now() + ttlMinutes * 60_000),
      };
      rows.push(row);
      return view(row);
    },
    async pending(of) {
      return rows.filter((row) => waits(row) && same(row, of)).map(view);
    },
    async find(of) {
      const row = rows.find((item) => same(item, of));
      return row ? view(row) : null;
    },
    async take({ status, outcomeCode = null, stateHash, ...match }) {
      const row = rows.find(
        (item) => waits(item) && same(item, stateHash === undefined ? match : { ...match, stateHash }),
      );
      if (!row) return false;
      Object.assign(row, { status, outcomeCode, decidedAt: new Date() });
      return true;
    },
    async settle({ id, status, outcomeCode }) {
      const row = rows.find((item) => item.id === id && item.status === "executing");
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
    confirmationId,
    approvals = memoryApprovals(),
    ...env
  }: {
    answers?: Record<string, FakeAnswer | ((call: FakeCall) => FakeAnswer | Promise<FakeAnswer>)>;
    principal?: Partial<ToolPrincipal>;
    access?: Partial<ToolAccess>;
    timeoutMs?: number;
    onRequest?: (request: Request) => void;
    /** Para a segunda chamada achar o código da primeira. */
    confirmations?: ReturnType<typeof memoryConfirmations>;
    /** O clique da pessoa neste pedido, em vez da chamada do modelo. */
    confirmationId?: string;
    /** Para a chamada seguinte achar o pedido de exclusão. */
    approvals?: ReturnType<typeof memoryApprovals>;
  } & Pick<ToolEnv, "budget" | "writeBudget"> = {},
) {
  const calls: FakeCall[] = [];
  const records: ToolCallRecord[] = [];
  const audits: { action: string; metadata: unknown; origin?: unknown }[] = [];

  const toolEnv: ToolEnv = { principal: testPrincipal(principal), access: testAccess(access), ...env };
  const deps: ToolDeps = {
    timeoutMs,
    origin: "http://localhost",
    confirmations: confirmations.store,
    approvals: approvals.store,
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
  };
  const clicked: ClickResult | null = confirmationId
    ? await confirmByClick({ confirmationId, tool, args, env: toolEnv }, deps)
    : null;
  const outcome = clicked?.outcome ?? (await runTool(tool, args, toolEnv, deps));
  return { outcome, clicked, calls, records, audits, confirmations, approvals };
}
