import { and, count, desc, eq, gte, sql } from "drizzle-orm";
import { withTenant } from "@/db/rls";
import { mcpConnection, toolCall, user } from "@/db/schema";
import {
  ACTIVITY_PAGE_SIZE,
  type AssistantActivityPage,
  type AssistantActivityQuery,
} from "@/lib/schemas/assistants";
import { TOOLS } from "@/lib/tools/catalog";

const titles = new Map(TOOLS.map(({ name, title }) => [name, title]));

/**
 * As chamadas feitas por assistentes de fora na organização, das mais novas para as mais antigas. Só as
 * do MCP: a atividade do chat tem rota própria.
 */
export function listAssistantActivity(
  tenantId: string,
  { connection, period, page }: AssistantActivityQuery,
): Promise<AssistantActivityPage> {
  const where = and(
    eq(toolCall.tenantId, tenantId),
    eq(toolCall.via, "mcp"),
    connection ? eq(toolCall.viaId, connection) : undefined,
    gte(toolCall.createdAt, sql`now() - make_interval(days => ${Number(period)})`),
  );

  return withTenant(tenantId, async (tx) => {
    const rows = await tx
      .select({
        id: toolCall.id,
        tool: toolCall.tool,
        category: toolCall.category,
        outcome: toolCall.outcome,
        createdAt: toolCall.createdAt,
        connectionId: toolCall.viaId,
        app: mcpConnection.appName,
        person: user.name,
      })
      .from(toolCall)
      .leftJoin(mcpConnection, eq(mcpConnection.id, toolCall.viaId))
      .leftJoin(user, eq(user.id, toolCall.userId))
      .where(where)
      .orderBy(desc(toolCall.createdAt), desc(toolCall.id))
      .limit(ACTIVITY_PAGE_SIZE)
      .offset((page - 1) * ACTIVITY_PAGE_SIZE);
    const [total] = await tx.select({ value: count() }).from(toolCall).where(where);

    return {
      items: rows.map((row) => ({
        ...row,
        title: titles.get(row.tool) ?? row.tool,
        createdAt: row.createdAt.toISOString(),
      })),
      total: total?.value ?? 0,
      page,
      pageSize: ACTIVITY_PAGE_SIZE,
    };
  });
}
