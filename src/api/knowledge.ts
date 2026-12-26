import { Readable } from "node:stream";
import { zValidator } from "@hono/zod-validator";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { requireAuth } from "@/api/auth";
import {
  authRateLimit,
  jsonBodyLimit,
  jsonBodyLimitOf,
  MINUTE,
  sameOrigin,
  validationError,
  validId,
} from "@/api/guards";
import { blockImpersonatedSession, blockWhileImpersonating } from "@/api/impersonation";
import { requirePermission, requireTenant, type TenantEnv } from "@/api/permissions";
import { clientKey, rateLimit } from "@/api/rate-limit";
import { handleTenantError } from "@/api/tenant-errors";
import { ASSISTANT_NOT_ALLOWED, currentPrincipal } from "@/lib/auth/principal";
import { getEnv } from "@/lib/env";
import { attachmentHeader } from "@/lib/files/types";
import {
  createBase,
  deleteBase,
  embeddingOptions,
  getBase,
  type KnowledgeActor,
  listBases,
  searchableBases,
  updateBase,
} from "@/lib/knowledge/base-store";
import { findInBase } from "@/lib/knowledge/chunk-store";
import {
  confirmPii,
  countDocuments,
  createFileDocument,
  createTextDocument,
  deleteDocument,
  getDocument,
  listDocuments,
  openOriginal,
  retryDocument,
} from "@/lib/knowledge/document-store";
import { knowledgeLimits, requireKnowledgeLimits } from "@/lib/knowledge/limits";
import { cancelReindex, reindexOverview, startReindex } from "@/lib/knowledge/reindex";
import { searchKnowledge } from "@/lib/knowledge/search";
import { confirmIdentity } from "@/lib/lgpd/identity";
import {
  createBaseSchema,
  findSchema,
  pageQuerySchema,
  reindexSchema,
  searchQuerySchema,
  textDocumentSchema,
  titleSchema,
  updateBaseSchema,
} from "@/lib/schemas/knowledge";
import { notFound, TenantRuleError } from "@/lib/tenant/errors";

/**
 * `/api/knowledge/*`: bases de conhecimento e documentos do tenant. Com `KNOWLEDGE_ENABLED` desligado,
 * tudo responde 404. Ler pede `knowledge:read`; mudar, `knowledge:manage`, fora da personificação.
 *
 * O conteúdo de um documento é dado: nunca vai para log, auditoria nem mensagem de erro.
 */
export const knowledgeRoutes = new Hono<TenantEnv>();

const moduleEnabled = createMiddleware(async (c, next) => {
  if (!getEnv().KNOWLEDGE_ENABLED) return c.json({ error: "Não encontrado." }, 404);
  c.header("Cache-Control", "no-store");
  await next();
});

knowledgeRoutes.onError(handleTenantError);
knowledgeRoutes.use("/api/knowledge/*", moduleEnabled, sameOrigin, authRateLimit);

const read = [requireAuth, requireTenant, requirePermission("knowledge", "read")] as const;
const manage = [requireAuth, requireTenant, requirePermission("knowledge", "manage")] as const;
const write = [...manage, blockWhileImpersonating] as const;

/** Ler segue aberto em somente leitura; **chamar um modelo**, não (a busca gera o vetor da pergunta). */
const blockWhenReadOnly = createMiddleware<TenantEnv>(async (c, next) => {
  if (c.get("tenant").accessMode === "read_only") {
    return c.json(
      { error: "Esta organização está em modo somente leitura.", code: "TENANT_READ_ONLY" },
      403,
    );
  }
  await next();
});

/**
 * A busca é `GET` e gasta: numa navegação vinda de outro site o cookie vai junto e não há `Origin`,
 * então `csrfGuard` e `sameOrigin` não veem. Sem o cabeçalho (chamada de dentro do servidor), segue.
 */
const blockFromOtherSites = createMiddleware(async (c, next) => {
  const site = c.req.header("Sec-Fetch-Site");
  if (site === "cross-site" || site === "same-site") {
    return c.json({ error: "Origem não permitida." }, 403);
  }
  await next();
});

/** A falha também conta: a chamada ao provedor já pode ter sido cobrada. */
const searchLimit = rateLimit({
  name: "knowledge-search",
  limit: 60,
  windowMs: MINUTE,
  key: (c) => c.get("user").id,
  refundOnError: false,
});

const passwordLimit = rateLimit({
  name: "knowledge-identity",
  limit: 5,
  windowMs: MINUTE,
  key: (c) => c.get("user").id,
});

/** Só o pedido que leva senha gasta tentativa: é o freio de quem tenta adivinhá-la. */
const identityLimit = createMiddleware(async (c, next) => {
  const body = (await c.req.json().catch(() => null)) as { identity?: unknown } | null;

  return body?.identity === undefined ? next() : passwordLimit(c, next);
});

/** O par que `searchKnowledge` aceita: quem responde a clientes diz quais bases, nunca todas. */
type Reach = { runId?: string } & (
  | { audience: "internal"; allowedBaseIds: "all" | readonly string[] }
  | { audience: "external"; allowedBaseIds: readonly string[] }
);

/**
 * O que quem chama pode ler. Na tela e nos assistentes, todas as bases da organização. Com a execução
 * de um agente, as da versão e a audiência dela. Tudo sai do principal, **nunca da entrada**: falha
 * fechada para o agente sem execução e para a execução com o contexto malformado.
 */
function reachOfCaller(): Reach {
  const principal = currentPrincipal();
  const run = principal?.run;
  if (!run) {
    if (principal?.via === "agent") {
      throw new TenantRuleError(403, ASSISTANT_NOT_ALLOWED.code, ASSISTANT_NOT_ALLOWED.error);
    }
    return { audience: "internal", allowedBaseIds: "all" };
  }

  return {
    audience: run.audience === "internal" ? "internal" : "external",
    allowedBaseIds: Array.isArray(run.knowledgeBaseIds) ? run.knowledgeBaseIds : [],
    runId: run.runId,
  };
}

const reaches = (
  { audience, allowedBaseIds }: Reach,
  base: { id: string; audience: string },
) =>
  (allowedBaseIds === "all" || allowedBaseIds.includes(base.id)) &&
  (audience === "internal" || base.audience === "external");

/**
 * O assistente que pede uma base que não alcança (de outra organização, fora da versão, interna em
 * conversa externa) recebe "não encontrada", e não "nada encontrado".
 */
async function requireReachable(tenantId: string, reach: Reach, baseIds: string[]) {
  const asked = [...new Set(baseIds)];
  const { allowedBaseIds, audience } = reach;
  const allowed =
    allowedBaseIds === "all" ? asked : asked.filter((id) => allowedBaseIds.includes(id));
  const found = await searchableBases(tenantId, allowed, audience);
  if (found.length !== asked.length) throw notFound("Base não encontrada.");
}

const actorOf = (c: Context<TenantEnv>): KnowledgeActor => ({
  userId: c.get("user").id,
  ip: clientKey(c),
});

/** Passar a responder a clientes expõe tudo o que está na base: pede a senha (e o código, com 2FA). */
async function confirmExternal(
  c: Context<TenantEnv>,
  identity: { password: string; totp?: string } | undefined,
) {
  if (!identity) {
    throw new TenantRuleError(
      403,
      "IDENTITY_REQUIRED",
      "Confirme com a sua senha para a base responder a clientes.",
    );
  }
  await confirmIdentity(c.get("user"), identity);
}

knowledgeRoutes.get("/api/knowledge/options", ...manage, async (c) =>
  c.json({ embeddingModels: await embeddingOptions() }),
);

/**
 * A busca por sentido. Quem tem `knowledge:read` lê todas as bases da organização. A pergunta vai na
 * URL (a spec a quer em `GET`, para a ferramenta de leitura): o log grava só o caminho.
 *
 * É a rota de `buscar_na_base_de_conhecimento`: aceita o principal, e tudo o que freia a tela (plano,
 * somente leitura, limite por minuto) vale para ele.
 */
knowledgeRoutes.get(
  "/api/knowledge/search",
  blockFromOtherSites,
  ...read,
  blockImpersonatedSession,
  blockWhenReadOnly,
  searchLimit,
  zValidator("query", searchQuerySchema, validationError),
  async (c) => {
    const tenantId = c.get("tenant").id;
    const { q, baseIds, limit } = c.req.valid("query");
    const reach = reachOfCaller();
    // Os vetores são pagos pela plataforma (ou pela chave da organização): pede a feature do plano.
    await requireKnowledgeLimits(tenantId);
    if (currentPrincipal() && baseIds) await requireReachable(tenantId, reach, baseIds);

    return c.json(
      await searchKnowledge({
        tenantId,
        userId: c.get("user").id,
        query: q,
        baseIds,
        limit,
        ...reach,
      }),
    );
  },
);

knowledgeRoutes.get("/api/knowledge/bases", ...read, async (c) => {
  const tenantId = c.get("tenant").id;
  const reach = reachOfCaller();
  const [bases, limits, documentsUsed] = await Promise.all([
    listBases(tenantId),
    knowledgeLimits(tenantId),
    countDocuments(tenantId),
  ]);

  return c.json({ bases: bases.filter((base) => reaches(reach, base)), limits, documentsUsed });
});

knowledgeRoutes.post(
  "/api/knowledge/bases",
  jsonBodyLimit,
  ...write,
  identityLimit,
  zValidator("json", createBaseSchema, validationError),
  async (c) => {
    const { identity, ...input } = c.req.valid("json");
    if (input.audience === "external") await confirmExternal(c, identity);
    const base = await createBase(c.get("tenant").id, input, actorOf(c));

    return c.json({ base }, 201);
  },
);

knowledgeRoutes.get("/api/knowledge/bases/:id", ...read, validId, async (c) =>
  c.json(await getBase(c.get("tenant").id, c.req.valid("param").id)),
);

knowledgeRoutes.patch(
  "/api/knowledge/bases/:id",
  jsonBodyLimit,
  ...write,
  identityLimit,
  validId,
  zValidator("json", updateBaseSchema, validationError),
  async (c) => {
    const tenantId = c.get("tenant").id;
    const { id } = c.req.valid("param");
    const { identity, ...changes } = c.req.valid("json");
    // Confere a base antes da senha: id alheio é 404 sem gastar tentativa.
    const current = await getBase(tenantId, id);
    const opening = changes.audience === "external" && current.base.audience !== "external";
    if (opening) await confirmExternal(c, identity);
    // `updateBase` confere de novo com a linha travada: outro pedido pode ter restringido a base.
    await updateBase(tenantId, id, changes, actorOf(c), { identityConfirmed: opening });

    return c.json(await getBase(tenantId, id));
  },
);

knowledgeRoutes.delete("/api/knowledge/bases/:id", ...write, validId, async (c) => {
  await deleteBase(c.get("tenant").id, c.req.valid("param").id, actorOf(c));

  return c.json({ ok: true });
});

knowledgeRoutes.get("/api/knowledge/bases/:id/reindex", ...manage, validId, async (c) =>
  c.json(await reindexOverview(c.get("tenant").id, c.req.valid("param").id)),
);

knowledgeRoutes.post(
  "/api/knowledge/bases/:id/reindex",
  jsonBodyLimit,
  ...write,
  validId,
  zValidator("json", reindexSchema, validationError),
  async (c) => {
    const tenantId = c.get("tenant").id;
    const { id } = c.req.valid("param");
    await startReindex(tenantId, id, c.req.valid("json").modelRef, actorOf(c));

    return c.json(await reindexOverview(tenantId, id), 202);
  },
);

knowledgeRoutes.post("/api/knowledge/bases/:id/reindex/cancel", ...write, validId, async (c) => {
  const tenantId = c.get("tenant").id;
  const { id } = c.req.valid("param");
  await cancelReindex(tenantId, id, actorOf(c));

  return c.json(await reindexOverview(tenantId, id));
});

knowledgeRoutes.get(
  "/api/knowledge/bases/:id/documents",
  ...read,
  validId,
  zValidator("query", pageQuerySchema, validationError),
  async (c) =>
    c.json(
      await listDocuments(c.get("tenant").id, c.req.valid("param").id, c.req.valid("query").page),
    ),
);

/** Teto do corpo: o do arquivo, ou o do texto com folga para o UTF-8 e o JSON. */
const documentBodyLimit = createMiddleware(async (c, next) => {
  const env = getEnv();
  const multipart = c.req.header("content-type")?.startsWith("multipart/form-data");
  const maxSize = multipart
    ? env.MAX_UPLOAD_MB * 1024 * 1024 + 16 * 1024
    : env.KNOWLEDGE_MAX_DOC_CHARS * 4 + 16 * 1024;

  return multipart
    ? bodyLimit({
        maxSize,
        onError: (ctx) =>
          ctx.json({ error: "Arquivo grande demais.", code: "FILE_TOO_LARGE" }, 413),
      })(c, next)
    : jsonBodyLimitOf(maxSize, "O texto é grande demais.")(c, next);
});

/**
 * Nos formatos de texto, vale a extensão: o navegador informa o Markdown como `text/markdown` ou nada,
 * e o Windows com Excel informa o CSV como planilha. O PDF segue o tipo declarado e a assinatura.
 */
const TEXT_EXTENSIONS: Record<string, string> = {
  txt: "text/plain",
  md: "text/plain",
  markdown: "text/plain",
  csv: "text/csv",
  json: "application/json",
};

const mimeOf = (file: File) =>
  TEXT_EXTENSIONS[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? file.type;

async function fileInput(c: Context<TenantEnv>) {
  const form = await c.req.parseBody().catch(() => null);
  const upload = form?.file;
  if (!(upload instanceof File)) {
    throw new TenantRuleError(400, "FILE_REQUIRED", "Envie o arquivo no campo file.");
  }
  if (upload.size > getEnv().MAX_UPLOAD_MB * 1024 * 1024) {
    throw new TenantRuleError(413, "FILE_TOO_LARGE", "Arquivo grande demais.");
  }
  const typed = typeof form?.title === "string" && form.title.trim() ? form.title : upload.name;
  const title = titleSchema.safeParse(typed.slice(0, 200));
  if (!title.success) throw new TenantRuleError(400, "INVALID_TITLE", "Título inválido.");

  return {
    title: title.data,
    name: upload.name,
    mime: mimeOf(upload),
    content: Buffer.from(await upload.arrayBuffer()),
  };
}

knowledgeRoutes.post(
  "/api/knowledge/bases/:id/documents",
  documentBodyLimit,
  ...write,
  rateLimit({
    name: "knowledge-document",
    limit: 20,
    windowMs: MINUTE,
    key: (c) => c.get("user").id,
  }),
  validId,
  async (c) => {
    const tenantId = c.get("tenant").id;
    const { id } = c.req.valid("param");

    if (c.req.header("content-type")?.startsWith("multipart/form-data")) {
      const document = await createFileDocument(tenantId, id, await fileInput(c), actorOf(c));
      return c.json({ document }, 201);
    }

    const parsed = textDocumentSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return c.json({ error: parsed.error.issues[0]?.message ?? "Dados inválidos." }, 400);
    }
    const document = await createTextDocument(tenantId, id, parsed.data, actorOf(c));

    return c.json({ document }, 201);
  },
);

knowledgeRoutes.post(
  "/api/knowledge/bases/:id/find",
  jsonBodyLimit,
  ...write,
  validId,
  zValidator("json", findSchema, validationError),
  async (c) =>
    c.json({
      matches: await findInBase(
        c.get("tenant").id,
        c.req.valid("param").id,
        c.req.valid("json").text,
      ),
    }),
);

knowledgeRoutes.get(
  "/api/knowledge/documents/:id",
  ...read,
  validId,
  zValidator("query", pageQuerySchema, validationError),
  async (c) =>
    c.json(
      await getDocument(c.get("tenant").id, c.req.valid("param").id, c.req.valid("query").page),
    ),
);

knowledgeRoutes.get("/api/knowledge/documents/:id/file", ...read, validId, async (c) => {
  const original = await openOriginal(c.get("tenant").id, c.req.valid("param").id);
  const { record, stream } = original.file ?? {};
  const name = record?.name ?? `${original.document.title}.txt`;

  return new Response(
    stream ? (Readable.toWeb(stream) as ReadableStream) : (original.text ?? ""),
    {
      headers: {
        "Content-Type": record?.mime ?? "text/plain; charset=utf-8",
        "Content-Disposition": attachmentHeader(name),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    },
  );
});

knowledgeRoutes.post("/api/knowledge/documents/:id/retry", ...write, validId, async (c) => {
  await retryDocument(c.get("tenant").id, c.req.valid("param").id, actorOf(c));

  return c.json({ ok: true });
});

knowledgeRoutes.post("/api/knowledge/documents/:id/confirm-pii", ...write, validId, async (c) => {
  await confirmPii(c.get("tenant").id, c.req.valid("param").id, actorOf(c));

  return c.json({ ok: true });
});

knowledgeRoutes.delete("/api/knowledge/documents/:id", ...write, validId, async (c) => {
  await deleteDocument(c.get("tenant").id, c.req.valid("param").id, actorOf(c));

  return c.json({ ok: true });
});
