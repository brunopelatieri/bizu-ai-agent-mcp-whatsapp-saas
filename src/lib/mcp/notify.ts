import { eq } from "drizzle-orm";
import { logError } from "@/api/log";
import { withPlatformScope } from "@/db/rls";
import { mcpConnection, organization, user } from "@/db/schema";
import { appUrl } from "@/lib/email/links";
import { sendEmail } from "@/lib/email/send";
import { assistantConnectedTemplate } from "@/lib/email/templates/assistant-connected";

/** Avisa a pessoa de que um aplicativo passou a agir em nome dela. Falha aqui não desfaz a conexão. */
export async function notifyConnected(connectionId: string) {
  try {
    const [row] = await withPlatformScope("mcp.notify", (tx) =>
      tx
        .select({
          scope: mcpConnection.scope,
          appName: mcpConnection.appName,
          appOrigin: mcpConnection.appOrigin,
          createdAt: mcpConnection.createdAt,
          email: user.email,
          name: user.name,
          organizationName: organization.name,
        })
        .from(mcpConnection)
        .innerJoin(user, eq(user.id, mcpConnection.userId))
        .leftJoin(organization, eq(organization.id, mcpConnection.tenantId))
        .where(eq(mcpConnection.id, connectionId)),
    );
    if (!row) return;
    const platform = row.scope === "platform";

    await sendEmail({
      to: row.email,
      ...assistantConnectedTemplate({
        name: row.name,
        appName: row.appName,
        appHost: new URL(row.appOrigin).host,
        organizationName: row.organizationName,
        connectedAt: row.createdAt,
        url: appUrl(platform ? "/admin/assistentes" : "/app/configuracoes/assistentes"),
      }),
      tags: { template: "assistant-connected" },
    });
  } catch (error) {
    logError("Falha no aviso de assistente conectado", error);
  }
}
