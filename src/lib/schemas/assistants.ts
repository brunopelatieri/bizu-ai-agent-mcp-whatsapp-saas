import { z } from "zod";
import {
  type MCP_PLATFORM_TOOL_SET,
  type McpTenantToolSet,
  mcpTenantToolSets,
} from "@/db/schema/mcp";
import { confirmIdentitySchema } from "@/lib/schemas/lgpd";

/** Contratos das telas de assistentes, compartilhados com o servidor (`docs/context/tech/31-mcp.md`). */

/** As áreas que uma conexão pode alcançar além do conjunto básico. */
export const ASSISTANT_SET_LABELS: Record<McpTenantToolSet, string> = {
  clientes: "Clientes",
  atendimento: "Atendimento",
  organizacao: "Organização",
  conhecimento: "Base de conhecimento",
};

const toolSets = z
  .array(z.enum(mcpTenantToolSets))
  .max(mcpTenantToolSets.length)
  .transform((sets) => [...new Set(sets)]);

/**
 * A resposta da tela de autorização de um assistente (`POST /api/me/assistants/authorization`).
 * `request` é a consulta assinada que a tela recebeu no endereço, sem o `?`.
 */
export const assistantAuthorizationSchema = z.discriminatedUnion("accept", [
  z.object({ accept: z.literal(false), request: z.string().min(1).max(8000) }),
  z.discriminatedUnion("scope", [
    z.object({
      accept: z.literal(true),
      request: z.string().min(1).max(8000),
      scope: z.literal("tenant"),
      tenantId: z.uuid(),
      writeEnabled: z.boolean(),
      deleteEnabled: z.boolean(),
      sets: toolSets,
      termsVersion: z.string().min(1).max(40),
    }),
    // Estrito: a conexão da plataforma só consulta, e organização, escrita ou área é recusada.
    z.strictObject({
      accept: z.literal(true),
      request: z.string().min(1).max(8000),
      scope: z.literal("platform"),
      termsVersion: z.string().min(1).max(40),
    }),
  ]),
]);

export type AssistantAuthorization = z.infer<typeof assistantAuthorizationSchema>;

/** `PUT /api/assistants/settings`: o estado inteiro do teto da organização. */
export const assistantSettingsSchema = z.strictObject({
  enabled: z.boolean(),
  writeEnabled: z.boolean(),
  deleteEnabled: z.boolean(),
  sets: toolSets,
  personalDataEnabled: z.boolean(),
  /** A versão do termo que o owner leu e aceita agora. */
  termsVersion: z.string().min(1).max(40).optional(),
  /** Senha (e código do 2FA) para ligar, liberar dado de cliente ou o pedido de exclusão. */
  identity: confirmIdentitySchema.optional(),
});

export type AssistantSettingsInput = z.infer<typeof assistantSettingsSchema>;

/** `PUT /api/admin/assistants/platform`: o interruptor da conexão da plataforma. */
export const platformAssistantsSchema = z.strictObject({
  enabled: z.boolean(),
  /** A versão do termo da plataforma que o proprietário leu e aceita agora. */
  termsVersion: z.string().min(1).max(40).optional(),
  /** Senha (e código do 2FA) para ligar. */
  identity: confirmIdentitySchema.optional(),
});

export type PlatformAssistantsInput = z.infer<typeof platformAssistantsSchema>;

const page = z.coerce.number().int().min(1).max(10_000).default(1);

export const assistantRequestQuerySchema = z.object({ request: z.string().min(1).max(8000) });
export const assistantConnectionsQuerySchema = z.object({ page });
export const adminAssistantsQuerySchema = z.object({
  page,
  /** Nome da organização. */
  q: z.string().trim().max(100).optional(),
});

export const ASSISTANT_PAGE_SIZE = 25;

export type AssistantSetOption = { id: McpTenantToolSet; label: string; personalData: boolean };

export type AssistantTerms = { version: string; title: string; paragraphs: string[] };

/** O que a tela de autorização mostra antes do clique. */
export type AssistantRequestView = {
  app: {
    /** Declarado pelo aplicativo: os hosts abaixo é que foram conferidos. */
    name: string;
    /** Nulo no registro automático, que não tem documento. */
    documentHost: string | null;
    returnHost: string;
    /** O retorno é um programa no próprio computador. */
    loopback: boolean;
    selfRegistered: boolean;
  };
  organizations: {
    id: string;
    name: string;
    ceiling: { write: boolean; delete: boolean; sets: McpTenantToolSet[] };
  }[];
  sets: AssistantSetOption[];
  terms: AssistantTerms;
  /** "Plataforma (administração)". Nulo para quem não cumpre as travas, sem dizer qual falta. */
  platform: { terms: AssistantTerms } | null;
};

/** Uma conexão ativa, com o que vale agora (a interseção dela com o teto da organização). */
export type AssistantConnection = {
  id: string;
  appName: string;
  appHost: string;
  canWrite: boolean;
  canRequestDelete: boolean;
  sets: ("basico" | McpTenantToolSet | typeof MCP_PLATFORM_TOOL_SET)[];
  lastUsedAt: string | null;
  createdAt: string;
};

export type MyAssistants = {
  /** O endereço que a pessoa cola no aplicativo. */
  address: string;
  /** `off`: desligado na organização; `plan`: o plano não inclui. */
  status: "on" | "off" | "plan";
  items: AssistantConnection[];
};

/** Um pedido de exclusão que espera a pessoa, com o registro lido agora. */
export type AssistantApproval = {
  id: string;
  /** O nome que o aplicativo declara. */
  appName: string;
  /** "Excluir o cliente". */
  action: string;
  requestedAt: string;
  expiresAt: string;
  record:
    | { kind: "ready"; label: string; details: string[]; impact: string[] }
    /** Mudou depois do pedido ou já não existe: só dá para recusar. */
    | { kind: "changed" | "missing" | "unreadable" };
};

export type AssistantSettingsView = {
  settings: {
    enabled: boolean;
    writeEnabled: boolean;
    deleteEnabled: boolean;
    sets: McpTenantToolSet[];
    personalDataEnabled: boolean;
    termsVersion: string | null;
    termsAcceptedAt: string | null;
  };
  terms: AssistantTerms;
  sets: AssistantSetOption[];
  planAllows: boolean;
};

export type AssistantPage<T> = { items: T[]; total: number; page: number; pageSize: number };

export type TeamAssistantConnection = AssistantConnection & { personName: string };

/** A conexão da plataforma, como o proprietário a vê. */
export type PlatformAssistantsView = {
  enabled: boolean;
  termsVersion: string | null;
  termsAcceptedAt: string | null;
  terms: AssistantTerms;
  address: string;
  /** Sem 2FA a pessoa liga o recurso, mas não conecta. */
  twoFactorEnabled: boolean;
  /** As de todos os proprietários. */
  items: TeamAssistantConnection[];
};

export type AdminAssistantsView = AssistantPage<
  TeamAssistantConnection & { tenantId: string; tenantName: string }
> & {
  installation: { allowedClients: string[]; dcrOrigins: string[] };
  apps: { name: string; host: string; disabled: boolean }[];
  /** Nulo para o suporte. */
  platform: PlatformAssistantsView | null;
};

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
