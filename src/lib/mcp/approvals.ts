import { and, eq } from "drizzle-orm";
import { withTenant } from "@/db/rls";
import { mcpConnection, mcpTenantSetting } from "@/db/schema";
import { MCP_FEATURE } from "@/lib/billing/constants";
import { hasFeature } from "@/lib/billing/features";
import { stillAllowed } from "@/lib/mcp/config";
import { effectiveAccess } from "@/lib/mcp/sets";
import type { AssistantApproval } from "@/lib/schemas/assistants";
import {
  type Approval,
  type AsPerson,
  decideApproval,
  type Decision,
  describeApproval,
} from "@/lib/tools/approval";
import { approvalStore } from "@/lib/tools/approval-store";
import { TOOLS } from "@/lib/tools/catalog";
import type { DefinedTool } from "@/lib/tools/types";

/**
 * Os pedidos de exclusão que chegaram por uma conexão MCP, para a pessoa **dela** decidir. A regra é do
 * núcleo (`src/lib/tools/approval.ts`); aqui ficam a origem `mcp` e as travas da conexão, relidas agora.
 */

type Person = { tenantId: string; userId: string };
type Request = { approval: Approval; tool: DefinedTool; appName: string };

/** As conexões da pessoa que ainda podem pedir exclusão, e em que áreas. */
async function deletingConnections({ tenantId, userId }: Person) {
  const rows = await withTenant(tenantId, (tx) =>
    tx
      .select({ connection: mcpConnection, setting: mcpTenantSetting })
      .from(mcpConnection)
      .innerJoin(mcpTenantSetting, eq(mcpTenantSetting.tenantId, mcpConnection.tenantId))
      .where(
        and(
          eq(mcpConnection.tenantId, tenantId),
          eq(mcpConnection.userId, userId),
          eq(mcpConnection.scope, "tenant"),
          eq(mcpConnection.status, "active"),
          eq(mcpTenantSetting.enabled, true),
        ),
      ),
  );
  if (rows.length === 0 || !(await hasFeature(tenantId, MCP_FEATURE))) return new Map<string, never>();

  return new Map(
    rows.flatMap(({ connection, setting }) => {
      // O escopo do token já foi conferido quando o pedido nasceu; aqui não há token.
      const { canRequestDelete, sets } = effectiveAccess(connection, setting, ["mcp:delete"]);
      return canRequestDelete && stillAllowed(connection)
        ? [[connection.id, { appName: connection.appName, sets: sets as readonly string[] }] as const]
        : [];
    }),
  );
}

/** Com uma trava fechada depois do pedido, ele some da tela e não pode mais ser aprovado. */
async function openRequests(person: Person): Promise<Request[]> {
  const approvals = await approvalStore.pending({ ...person, via: "mcp" });
  if (approvals.length === 0) return [];

  const connections = await deletingConnections(person);
  return approvals.flatMap((approval) => {
    const connection = connections.get(approval.viaId);
    const tool = TOOLS.find(({ name }) => name === approval.tool);
    return connection && tool?.approval && connection.sets.includes(tool.set)
      ? [{ approval, tool, appName: connection.appName }]
      : [];
  });
}

export const countApprovals = async (person: Person) => (await openRequests(person)).length;

export async function listApprovals(person: Person, send: AsPerson): Promise<AssistantApproval[]> {
  return Promise.all(
    (await openRequests(person)).map(async ({ approval, tool, appName }) => {
      const now = await describeApproval(tool, approval, send);
      return {
        id: approval.id,
        appName,
        action: tool.approval?.action ?? tool.title,
        requestedAt: approval.createdAt.toISOString(),
        expiresAt: approval.expiresAt.toISOString(),
        // A resposta de erro da rota não segue: a tela só diz que não deu para ler.
        record:
          now.kind === "ready"
            ? { kind: now.kind, label: now.label, details: [...now.details], impact: [...now.impact] }
            : { kind: now.kind },
      };
    }),
  );
}

/** `null`: o pedido não existe para esta pessoa, aqui. */
export async function decide(
  person: Person,
  approvalId: string,
  decision: "approve" | "refuse",
  send: AsPerson,
  ip: string,
): Promise<Decision | null> {
  const approval = await approvalStore.find({ ...person, id: approvalId, via: "mcp" });
  if (!approval) return null;
  const tool = TOOLS.find(({ name }) => name === approval.tool);
  if (!tool?.approval) return { kind: "unavailable" };
  if (decision === "approve") {
    const open = await openRequests(person);
    if (!open.some((request) => request.approval.id === approvalId)) return { kind: "unavailable" };
  }
  const { viaId } = approval;
  return decideApproval({ ...person, via: "mcp", viaId, approvalId, decision, tool, send, ip });
}
