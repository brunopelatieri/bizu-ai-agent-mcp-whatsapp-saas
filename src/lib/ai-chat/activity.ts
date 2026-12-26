import { and, count, desc, eq, gte, notInArray, sql } from "drizzle-orm";
import { withTenant } from "@/db/rls";
import { toolCall, user } from "@/db/schema";
import { AI_ACTIVITY_PAGE, type AiActivityPage, type AiActivityQuery } from "@/lib/schemas/ai-chat";
import { TOOLS } from "@/lib/tools/catalog";

/** Pelo nome, e não pela pessoa: excluída a conta do cliente, a linha fica sem dono. */
const PORTAL_TOOLS = TOOLS.filter(({ scope }) => scope === "portal").map(({ name }) => name);

const titles = new Map(TOOLS.map(({ name, title }) => [name, title]));

/**
 * As ferramentas que o assistente usou na organização, das mais novas para as mais antigas. Diz quem,
 * qual e quando; a conversa é privada, e nem o id dela sai daqui. As do portal ficam de fora: das
 * conversas dos clientes, a organização só vê contagens.
 */
export function listActivity(
  tenantId: string,
  { period, page }: AiActivityQuery,
): Promise<AiActivityPage> {
  const where = and(
    eq(toolCall.tenantId, tenantId),
    eq(toolCall.via, "assistant"),
    notInArray(toolCall.tool, PORTAL_TOOLS),
    gte(toolCall.createdAt, sql`now() - make_interval(days => ${Number(period)})`),
  );

  return withTenant(tenantId, async (tx) => {
    const rows = await tx
      .select({
        id: toolCall.id,
        tool: toolCall.tool,
        outcome: toolCall.outcome,
        createdAt: toolCall.createdAt,
        person: user.name,
      })
      .from(toolCall)
      .leftJoin(user, eq(user.id, toolCall.userId))
      .where(where)
      .orderBy(desc(toolCall.createdAt), desc(toolCall.id))
      .limit(AI_ACTIVITY_PAGE)
      .offset((page - 1) * AI_ACTIVITY_PAGE);
    const [total] = await tx.select({ value: count() }).from(toolCall).where(where);

    return {
      items: rows.map(({ tool, createdAt, ...row }) => ({
        ...row,
        title: titles.get(tool) ?? tool,
        createdAt: createdAt.toISOString(),
      })),
      total: total?.value ?? 0,
      page,
      pageSize: AI_ACTIVITY_PAGE,
    };
  });
}
