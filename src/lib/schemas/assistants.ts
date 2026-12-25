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

export const ACTIVITY_PAGE_SIZE = 25;
export const activityPeriods = ["7", "30", "90"] as const;
export type ActivityPeriod = (typeof activityPeriods)[number];

/** `GET /api/assistants/activity`: `period` em dias, contados para trás a partir de agora. */
export const assistantActivityQuerySchema = z.object({
  connection: z.uuid().optional(),
  period: z.enum(activityPeriods).default("30"),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});
export type AssistantActivityQuery = z.infer<typeof assistantActivityQuerySchema>;

/** Uma chamada de ferramenta. Não há argumento nem resultado para mostrar: o banco não os guarda. */
export type AssistantActivityItem = {
  id: string;
  /** O nome técnico e o título que a pessoa lê. */
  tool: string;
  title: string;
  category: "read" | "write" | "configure" | "delete";
  outcome: "ok" | "refused" | "error" | "simulated";
  createdAt: string;
  connectionId: string;
  /** Nulos quando a conexão já saiu pela retenção ou a pessoa foi removida. */
  app: string | null;
  person: string | null;
};
export type AssistantActivityPage = {
  items: AssistantActivityItem[];
  total: number;
  page: number;
  pageSize: number;
};
