import { zValidator } from "@hono/zod-validator";
import { type Context, Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { createMiddleware } from "hono/factory";
import { Readable } from "node:stream";
import { jsonBodyLimit, jsonBodyLimitOf, MINUTE, validationError, validId } from "@/api/guards";
import { blockWhileImpersonating } from "@/api/impersonation";
import { requirePermission } from "@/api/permissions";
import { clientKey, rateLimit } from "@/api/rate-limit";
import { handleTenantError } from "@/api/tenant-errors";
import { ownAttachment, storeAttachment } from "@/lib/ai-chat/attachments";
import {
  ATTACHMENT_UPLOADS_PER_WINDOW,
  CHAT_BODY_MAX_BYTES,
  DECISIONS_PER_MINUTE,
} from "@/lib/ai-chat/limits";
import { currentDefault, toOption } from "@/lib/ai-chat/models";
import {
  assertMessageLength,
  mountConversation,
  requireNotice,
  staffRateLimit,
} from "@/lib/ai-chat/routes/conversation";
import { type ChatEnv, ownerOf, requireChatOn, teamGuards } from "@/lib/ai-chat/routes/guards";
import { assertSelectable, noticeAccepted, selectableModels } from "@/lib/ai-chat/settings-store";
import { personNotice } from "@/lib/ai-chat/terms";
import { confirmRequest, refuseDecision } from "@/lib/ai-chat/decisions";
import { areasOf, cardTools } from "@/lib/ai-chat/tools";
import { runTurn } from "@/lib/ai-chat/turn";
import { visibleParts } from "@/lib/ai-chat/visible-parts";
import { ASSISTANT_NOT_ALLOWED, currentPrincipal } from "@/lib/auth/principal";
import { monthlyMessageLimit, monthlyMessagesUsed } from "@/lib/ai/usage-store";
import { getEnv } from "@/lib/env";
import { openFile } from "@/lib/files";
import { attachmentHeader } from "@/lib/files/types";
import {
  type AiChatConfig,
  type AiAttachment,
  type AiDecisionResult,
  attachmentParamSchema,
  chatRequestSchema,
  confirmationParamSchema,
} from "@/lib/schemas/ai-chat";
import { TenantRuleError } from "@/lib/tenant/errors";

/**
 * `/api/ai/*` da equipe. A conversa é privada da pessoa (C18): o dono vem da sessão, e a de outra
 * pessoa é 404. Quem personifica não lê nem escreve conversa (C27).
 */
export const chatRoutes = new Hono<ChatEnv>();

chatRoutes.onError(handleTenantError);

const mayUse = requirePermission("ai_chat", "use");

chatRoutes.use("/api/ai/config", ...teamGuards, mayUse, requireChatOn);

/** O envio de anexo é o único pedido de `threads` com arquivo: o limite dele é o do arquivo. */
const uploadBodyLimit: MiddlewareHandler = (c, next) =>
  bodyLimit({
    // Os poucos KB a mais são do envelope do multipart.
    maxSize: getEnv().MAX_UPLOAD_MB * 1024 * 1024 + 16 * 1024,
    onError: (ctx) => ctx.json({ error: "Arquivo grande demais.", code: "FILE_TOO_LARGE" }, 413),
  })(c, next);

const threadBodyLimit: MiddlewareHandler = (c, next) =>
  c.req.method === "POST" && c.req.path.endsWith("/attachments")
    ? uploadBodyLimit(c, next)
    : jsonBodyLimit(c, next);

// Conversa, leitura também, e toda escrita: nunca em nome de outra pessoa.
for (const [path, limit] of [
  ["/api/ai/notice", jsonBodyLimit],
  ["/api/ai/threads/*", threadBodyLimit],
  ["/api/ai/chat", jsonBodyLimitOf(CHAT_BODY_MAX_BYTES)],
] as const) {
  chatRoutes.use(path, ...teamGuards, limit, mayUse, blockWhileImpersonating, requireChatOn);
}

chatRoutes.get("/api/ai/config", async (c) => {
  const owner = ownerOf(c);
  const { tenantId } = owner;
  const [accepted, models, { defaultModel, keyRefused }, used, limit] = await Promise.all([
    noticeAccepted(owner),
    selectableModels(tenantId),
    currentDefault(tenantId),
    monthlyMessagesUsed(tenantId),
    monthlyMessageLimit(tenantId),
  ]);
  const setting = c.get("aiSetting");
  const { modelChoiceEnabled } = setting;

  return c.json<AiChatConfig>({
    notice: { ...personNotice(), accepted },
    models: modelChoiceEnabled ? models.map(toOption) : [],
    defaultModel,
    keyRefused,
    modelChoiceEnabled,
    areas: areasOf(setting, c.get("permissions")),
    usage: { used, limit },
    maxInputChars: getEnv().AI_MAX_INPUT_CHARS,
    readOnly: c.get("tenant").accessMode === "read_only",
    canManage: c.get("permissions").includes("ai_chat:manage"),
  });
});

const showsSources = (c: Context<ChatEnv>) =>
  areasOf(c.get("aiSetting"), c.get("permissions")).includes("conhecimento");
const cardsOf = (c: Context<ChatEnv>) => cardTools(c.get("aiSetting"), c.get("permissions"));

mountConversation(chatRoutes, {
  base: "/api/ai",
  ownerOf,
  showsSources,
  cardsOf,
  assertModel: async (c, modelId) => {
    if (!c.get("aiSetting").modelChoiceEnabled) {
      throw new TenantRuleError(
        403,
        "AI_MODEL_CHOICE_DISABLED",
        "Nesta organização, quem administra escolhe o modelo.",
      );
    }
    await assertSelectable(c.get("tenant").id, modelId);
  },
});

// --- Confirmação por clique (AC4) ---------------------------------------------------------------

const decisionRateLimit = rateLimit({
  name: "ai-decision",
  limit: DECISIONS_PER_MINUTE,
  windowMs: MINUTE,
  key: (c) => c.get("user").id,
});

/** Só a pessoa clica. `requireAuth` aceita um assistente em outras rotas; nestas, ninguém age por ela. */
const personOnly = createMiddleware(async (c, next) => {
  if (currentPrincipal()) return c.json(ASSISTANT_NOT_ALLOWED, 403);
  await next();
});

const DECISION = "/api/ai/threads/:id/confirmations/:confirmationId";
const decisionParams = zValidator("param", confirmationParamSchema, validationError);

const shownPart = (c: Context<ChatEnv>, part: unknown, continues = false): AiDecisionResult => ({
  continues,
  part: visibleParts([part], { sources: showsSources(c), cards: cardsOf(c) })[0],
});

chatRoutes.post(`${DECISION}/confirm`, personOnly, decisionRateLimit, decisionParams, async (c) => {
  const { id, confirmationId } = c.req.valid("param");
  const { part, continues } = await confirmRequest({
    ...ownerOf(c),
    sessionId: c.get("session").id,
    threadId: id,
    confirmationId,
  });
  return c.json(shownPart(c, part, continues));
});

/** Só reduz: fica aberta com a organização em somente leitura (`EXACT_WHEN_READ_ONLY`). */
chatRoutes.post(`${DECISION}/refuse`, personOnly, decisionRateLimit, decisionParams, async (c) => {
  const { id, confirmationId } = c.req.valid("param");
  return c.json(shownPart(c, await refuseDecision({ ...ownerOf(c), threadId: id, confirmationId })));
});

// --- Anexos (AC9) -------------------------------------------------------------------------------

const uploadRateLimit = rateLimit({
  name: "ai-attachment",
  limit: ATTACHMENT_UPLOADS_PER_WINDOW,
  windowMs: 10 * MINUTE,
  key: (c) => c.get("user").id,
});

chatRoutes.post("/api/ai/threads/:id/attachments", uploadRateLimit, validId, requireNotice(ownerOf), async (c) => {
  const form = await c.req.parseBody().catch(() => null);
  const upload = form?.file;
  if (!(upload instanceof File)) {
    throw new TenantRuleError(400, "FILE_REQUIRED", "Envie o arquivo no campo file.");
  }

  const { id } = c.req.valid("param");
  return c.json<{ attachment: AiAttachment }>(
    { attachment: await storeAttachment(ownerOf(c), id, upload, clientKey(c)) },
    201,
  );
});

/** O próprio anexo, sempre como arquivo para baixar. `/api/files` não o abre. */
chatRoutes.get(
  "/api/ai/threads/:id/attachments/:fileId",
  zValidator("param", attachmentParamSchema, validationError),
  async (c) => {
    const { id, fileId } = c.req.valid("param");
    const owner = ownerOf(c);
    await ownAttachment(owner, id, fileId);
    const { record, stream } = await openFile(owner.tenantId, fileId);

    return new Response(Readable.toWeb(stream) as ReadableStream, {
      headers: {
        "Content-Type": record.mime,
        "Content-Length": String(record.size),
        "Content-Disposition": attachmentHeader(record.name),
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  },
);

/** Ordem das travas em `spec-modelo.md`: da mais barata à mais cara, e nenhuma escreve antes da última. */
chatRoutes.post(
  "/api/ai/chat",
  requireNotice(ownerOf),
  staffRateLimit,
  zValidator("json", chatRequestSchema, validationError),
  async (c) => {
    const request = c.req.valid("json");
    assertMessageLength(request.message?.text);

    const { name, role } = c.get("tenant");
    return runTurn({
      owner: ownerOf(c),
      sessionId: c.get("session").id,
      tenant: { name, role },
      setting: c.get("aiSetting"),
      request,
    });
  },
);
