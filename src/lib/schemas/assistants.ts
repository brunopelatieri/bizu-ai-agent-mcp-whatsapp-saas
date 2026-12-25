import { z } from "zod";
import { mcpTenantToolSets } from "@/db/schema/mcp";

/**
 * A resposta da tela de autorização de um assistente (`POST /api/me/assistants/authorization`).
 * `request` é a consulta assinada que a tela recebeu no endereço, sem o `?`.
 */
export const assistantAuthorizationSchema = z.discriminatedUnion("accept", [
  z.object({ accept: z.literal(false), request: z.string().min(1).max(8000) }),
  z.object({
    accept: z.literal(true),
    request: z.string().min(1).max(8000),
    /** `platform` entra com a conexão da plataforma. */
    scope: z.literal("tenant"),
    tenantId: z.uuid(),
    writeEnabled: z.boolean(),
    deleteEnabled: z.boolean(),
    sets: z
      .array(z.enum(mcpTenantToolSets))
      .max(mcpTenantToolSets.length)
      .transform((sets) => [...new Set(sets)]),
    termsVersion: z.string().min(1).max(40),
  }),
]);

export type AssistantAuthorization = z.infer<typeof assistantAuthorizationSchema>;
