import type { DeclaredRoute } from "@/lib/tools/types";

/**
 * O que uma ferramenta pode declarar. As listas são por caminho **declarado**; o despachante só chama o
 * que passou por aqui. Tirar uma linha pede spec própria (`docs/specs/mcp/spec-ferramentas.md`, "O que
 * nunca vira ferramenta").
 */

type Method = DeclaredRoute["method"];
type Rule = { methods: "any" | "write" | readonly Method[]; path: RegExp; why: string };

const under = (path: string) => new RegExp(`^${path}(/|$)`);

export const BLOCKED_ROUTES: readonly Rule[] = [
  { methods: ["POST"], path: /^\/api\/inbox\/conversations$/, why: "inicia conversa no WhatsApp" },
  { methods: "write", path: /^\/api\/inbox\/.*\/messages(\/|$)/, why: "envia WhatsApp" },
  {
    methods: "any",
    path: /^\/api\/inbox\/.*\/(retry|transfer|templates|agent)(\/|$)/,
    why: "envia WhatsApp ou devolve a conversa ao agente",
  },
  { methods: "any", path: /^\/api\/inbox\/(.*\/)?(media|events)[^/]*(\/|$)/, why: "mídia e fluxo SSE" },
  {
    methods: "any",
    path: /^\/api\/customers\/(.*\/)?(invite|import|imports|phone-change|team-link)(\/|$)/,
    why: "convite, entrada em massa, link de verificação ou vínculo com a equipe",
  },
  { methods: "write", path: under("/api/team"), why: "equipe" },
  { methods: "write", path: under("/api/roles"), why: "papéis" },
  { methods: "any", path: under("/api/invitations"), why: "convites" },
  { methods: "write", path: under("/api/billing"), why: "cobrança" },
  { methods: "write", path: under("/api/tenant"), why: "propriedade da organização" },
  {
    methods: "any",
    path: /^\/api\/tenant\/(security|support-grant|deletion)[^/]*(\/|$)/,
    why: "segurança, consentimento do suporte e exclusão da organização",
  },
  { methods: "write", path: under("/api/me"), why: "a conta da pessoa" },
  {
    methods: "any",
    path: /^\/api\/me\/(sessions|export|deletion|assistants|invitations|phone-verification)[^/]*(\/|$)/,
    why: "sessões, exportação, exclusão, convites, telefone e as próprias conexões",
  },
  { methods: "any", path: /^\/api\/(contact|csp-report)(\/|$)/, why: "envia e-mail ou é do navegador" },
  { methods: "any", path: under("/api/avatars"), why: "foto de pessoas" },
  { methods: "any", path: /^\/api\/phone-verifications?(\/|$)/, why: "liberação de telefone" },
  { methods: "any", path: under("/api/files"), why: "arquivos" },
  { methods: "write", path: under("/api/channels"), why: "credenciais e pareamento" },
  // Fora a lista e o canal, tudo sob `/api/channels` é de módulo: QR, webhook, modelos, verificação.
  { methods: "any", path: /^\/api\/channels\/(?!:\w+$)/, why: "rota de módulo de canal" },
  { methods: "any", path: /^\/api\/(auth|auth-ext|webhooks|mcp)(\/|$)/, why: "autenticação e webhooks" },
  { methods: "any", path: under("/api/assistants"), why: "a configuração dos próprios assistentes" },
  { methods: "any", path: under("/api/ai"), why: "o próprio chat" },
  { methods: "any", path: under("/api/agents"), why: "o agente não se reconfigura" },
  { methods: "write", path: under("/api/knowledge"), why: "a base é editada só na tela" },
  { methods: "any", path: /^\/api\/knowledge(?!\/(bases|search)$)/, why: "só listar bases e buscar" },
];

/** O `DELETE` que a **pessoa** executa ao aprovar um pedido. Nenhum outro registro tem ferramenta de exclusão. */
export const APPROVABLE_ROUTES: readonly string[] = [
  "/api/customers/:id",
  "/api/tags/:id",
  "/api/custom-fields/:id",
];

/** `DELETE` que uma ferramenta de escrita alcança: desfaz um vínculo, não apaga registro. */
export const DELETE_OUTSIDE_DELETE: Readonly<Record<string, string>> = {
  "/api/customers/:id/tags/:tagId": "tira a etiqueta do cliente; a etiqueta e o cliente ficam",
};

/**
 * Os `GET` da plataforma (conexão MCP e chat do `/admin`), e nada mais: `requireAuth` e `requirePlatform` recusam ao principal
 * de plataforma o que não está aqui. Nenhuma lê os clientes dos owners (`tests/db/mcp-platform.test.ts`).
 */
export const PLATFORM_READABLE: readonly string[] = [
  "/api/admin/overview",
  "/api/admin/tenants",
  "/api/admin/tenants/:id",
  "/api/admin/plans",
  "/api/admin/users",
  "/api/admin/users/:id",
];

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const exact = (path: string) => new RegExp(`^${path.replaceAll(":id", UUID)}$`, "i");
const PLATFORM_PATHS = PLATFORM_READABLE.map(exact);

/** O pedido, como chegou, é uma leitura da lista? Só `GET` (nem `HEAD`), pelo caminho inteiro. */
export const isPlatformRead = (method: string, path: string) =>
  method === "GET" && PLATFORM_PATHS.some((pattern) => pattern.test(path));

/**
 * O que um assistente grava na caixa de entrada, e nada mais: a guarda da rota (`src/api/inbox.ts`) recusa
 * ao principal toda outra escrita. Enviar, reenviar, abrir conversa e marcar como lida ficam fora.
 */
export const INBOX_WRITABLE: readonly string[] = [
  "POST /api/inbox/conversations/:id/claim",
  "POST /api/inbox/conversations/:id/assign",
  "POST /api/inbox/conversations/:id/status",
  "PUT /api/inbox/messages/:id/favorite",
  "PATCH /api/inbox/contacts/:id",
  "POST /api/inbox/contacts/:id/link",
  "POST /api/inbox/contacts/:id/customer",
];

const INBOX_REQUESTS = INBOX_WRITABLE.map(exact);

/** O pedido, como chegou, é uma escrita da lista? */
export const isInboxWrite = (method: string, path: string) =>
  INBOX_REQUESTS.some((pattern) => pattern.test(`${method} ${path}`));

/**
 * Os `GET` do assistente no portal. A rota passa por `requirePortalTenant`, não escreve e não recebe id:
 * a ficha sai sempre da sessão. `/api/portal/me` fica fora: mostra todas as organizações da pessoa.
 */
export const PORTAL_READABLE: readonly string[] = ["/api/portal/customer"];
const PORTAL_PATHS = PORTAL_READABLE.map(exact);

/** Como `isPlatformRead`, para o principal de portal (`requirePortalAuth`). */
export const isPortalRead = (method: string, path: string) =>
  method === "GET" && PORTAL_PATHS.some((pattern) => pattern.test(path));

const SEGMENT = "[a-z][a-z0-9]*(?:-[a-z0-9]+)*";
const PATH = new RegExp(`^/api(?:/(?:${SEGMENT}|:[a-z][A-Za-z0-9]*))+$`);

export const paramsOf = (path: string) =>
  [...path.matchAll(/:([A-Za-z0-9]+)/g)].map((match) => match[1] ?? "");

const blockedBy = ({ method, path }: DeclaredRoute) =>
  BLOCKED_ROUTES.find(
    (rule) =>
      rule.path.test(path) &&
      (rule.methods === "any" ||
        (rule.methods === "write" ? method !== "GET" : rule.methods.includes(method))),
  );

/** Forma da rota, tipos dos parâmetros e a lista negra. Vale para toda rota declarada. */
export function assertRoute(route: DeclaredRoute, scope: "tenant" | "platform" | "portal") {
  const { method, path, params = {} } = route;
  const label = `rota ${method} ${path}`;
  if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) throw new Error(`${label}: método`);
  if (!PATH.test(path)) throw new Error(`${label}: caminho inválido`);

  const names = paramsOf(path);
  for (const name of names) {
    if (params[name] !== "uuid" && params[name] !== "int") {
      throw new Error(`${label}: falta o tipo de :${name}`);
    }
  }
  const unknown = Object.keys(params).find((name) => !names.includes(name));
  if (unknown) throw new Error(`${label}: :${unknown} não está no caminho`);

  const positive = { platform: PLATFORM_READABLE, portal: PORTAL_READABLE } as const;
  if (scope !== "tenant") {
    const list = scope === "platform" ? "PLATFORM_READABLE" : "PORTAL_READABLE";
    if (method !== "GET" || !positive[scope].includes(path)) throw new Error(`${label}: fora de ${list}`);
    return;
  }
  if (under("/api/(admin|portal)").test(path)) throw new Error(`${label}: é de outro escopo`);
  const blocked = blockedBy(route);
  if (blocked) throw new Error(`${label}: nunca vira ferramenta (${blocked.why})`);
}
