import { runAs, type ToolPrincipal } from "@/lib/auth/principal";
import { getEnv } from "@/lib/env";
import { apiFailure, toolError } from "@/lib/tools/errors";
import type { ApiResult, CallRequest, DeclaredRoute, DefinedTool } from "@/lib/tools/types";

/**
 * O despachante: a ferramenta chama a rota da API **em processo**, em nome do principal, pela mesma
 * cadeia de guardas da tela. É o único lugar que chama `runAs` (`src/lib/mcp/architecture.test.ts`).
 */

const TIMEOUT_MS = 50_000;
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

const SEGMENT: Record<string, RegExp> = {
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  int: /^(0|[1-9][0-9]{0,14})$/,
};

export type Fetch = (request: Request) => Response | Promise<Response>;

let warm: Promise<Fetch> | undefined;

/**
 * A API importa o módulo MCP, que importa este arquivo: o `import` fica para a primeira chamada. O que
 * vive além do pedido (a API, o pool, o Better Auth) nasce **fora** de `runAs`, porque tudo o que nasce
 * dentro herda o principal.
 */
function apiFetch(): Promise<Fetch> {
  warm ??= (async () => {
    const [{ api }, { getDb }, { getAuth }] = await Promise.all([
      import("@/api/app"),
      import("@/db"),
      import("@/lib/auth/server"),
    ]);
    getDb();
    getAuth();
    return (request: Request) => api.fetch(request);
  })().catch((error: unknown) => {
    warm = undefined;
    throw error;
  });
  return warm;
}

/** `null`: um segmento não tem a forma declarada. */
export function buildPath(route: DeclaredRoute, params: CallRequest["params"] = {}) {
  let valid = true;
  const path = route.path.replace(/:([A-Za-z0-9]+)/g, (_match, name: string) => {
    const value = Object.hasOwn(params, name) ? String(params[name]) : "";
    if (!SEGMENT[route.params?.[name] ?? ""]?.test(value)) valid = false;
    return value;
  });
  return valid ? path : null;
}

export function buildRequest(
  origin: string,
  route: DeclaredRoute,
  path: string,
  { query, body }: CallRequest,
) {
  const url = new URL(path, origin);
  if (url.pathname !== path) throw new Error("Caminho diferente do declarado");
  for (const [name, value] of Object.entries(query ?? {})) {
    if (value !== undefined) url.searchParams.set(name, String(value));
  }

  // Nenhum cabeçalho do pedido original segue: nem cookie, nem token, nem origem.
  return new Request(url, {
    method: route.method,
    headers: {
      accept: "application/json",
      // Também sem corpo: escrita sem tipo parece formulário para o `csrfGuard`, que a recusa.
      ...(route.method === "GET" ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

class TooLarge extends Error {}

/** Lê até o teto: acima dele para de ler, em vez de guardar tudo na memória. */
async function readJson(response: Response): Promise<unknown> {
  if (response.status === 204 || !response.body) return null;
  if (!/^application\/json\b/i.test(response.headers.get("content-type") ?? "")) {
    await response.body.cancel();
    throw new TooLarge();
  }

  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_RESPONSE_BYTES) {
      await reader.cancel();
      throw new TooLarge();
    }
    chunks.push(value);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    // A mensagem do `JSON.parse` traz um trecho do texto, e este erro vai para o log.
    throw new Error("A rota respondeu um JSON inválido");
  }
}

async function answer(response: Response): Promise<ApiResult> {
  const { status } = response;
  if (!response.ok) {
    const body = await readJson(response).catch(() => null);
    return { ok: false, status, failure: apiFailure(status, body) };
  }
  try {
    return { ok: true, status, data: await readJson(response) };
  } catch (error) {
    if (!(error instanceof TooLarge)) throw error;
    return { ok: false, status, failure: toolError("resposta_grande_demais") };
  }
}

type DispatchOptions = {
  tool: DefinedTool;
  principal: ToolPrincipal;
  /** Lança se a rota de escrita ainda não pode sair. Conferido antes de montar o pedido. */
  beforeWrite: () => void;
  /** Uma rota de escrita respondeu bem, ou falhou por dentro ou passou do prazo e pode ter gravado. */
  onWritten: () => void;
  /** Os três a seguir, só em teste. */
  fetch?: Fetch;
  origin?: string;
  timeoutMs?: number;
};

export function createDispatcher({
  tool,
  principal,
  beforeWrite,
  onWritten,
  fetch,
  origin,
  timeoutMs = TIMEOUT_MS,
}: DispatchOptions) {
  return async function call(name: string, request: CallRequest = {}): Promise<ApiResult> {
    const route = Object.hasOwn(tool.routes, name) ? tool.routes[name] : undefined;
    if (!route) throw new Error(`Ferramenta ${tool.name}: rota não declarada`);
    const writes = route.method !== "GET";
    if (writes) beforeWrite();

    const path = buildPath(route, request.params);
    if (path === null) return { ok: false, status: 404, failure: toolError("nao_encontrado") };
    const outgoing = buildRequest(origin ?? getEnv().APP_URL, route, path, request);
    const send = fetch ?? (await apiFetch());

    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<ApiResult>((resolve) => {
      timer = setTimeout(() => {
        // A rota segue rodando e pode gravar: sem saber, conta como gravado.
        if (writes) onWritten();
        resolve({ ok: false, status: 504, failure: toolError("tempo_esgotado") });
      }, timeoutMs);
    });
    const work = runAs(principal, async () => {
      const response = await send(outgoing);
      // Antes de ler o corpo: a rota já gravou, mesmo que a leitura falhe. Com 5xx ela pode ter gravado e
      // falhado depois: sem saber, conta como gravado.
      if (writes && (response.ok || response.status >= 500)) onWritten();
      return answer(response);
    });

    try {
      return await Promise.race([work, timeout]);
    } finally {
      clearTimeout(timer);
      // Falha depois do prazo já não tem quem a trate.
      work.catch(() => {});
    }
  };
}
