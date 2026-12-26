import { zValidator } from "@hono/zod-validator";
import { Hono, type MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { Readable } from "node:stream";
import { jsonBodyLimit, jsonBodyLimitOf, MINUTE, validationError, validId } from "@/api/guards";
import { blockWhileImpersonating } from "@/api/impersonation";
import { requirePermission } from "@/api/permissions";
import { clientKey, rateLimit } from "@/api/rate-limit";
import { handleTenantError } from "@/api/tenant-errors";
import type { AiMessageRow } from "@/db/schema/ai";
import { ownAttachment, storeAttachment } from "@/lib/ai-chat/attachments";
import { turnComposer } from "@/lib/ai-chat/composer";
import { noticeRequired } from "@/lib/ai-chat/errors";
import { ATTACHMENT_UPLOADS_PER_WINDOW, CHAT_BODY_MAX_BYTES } from "@/lib/ai-chat/limits";
import { currentDefault, labelsByRef, toOption } from "@/lib/ai-chat/models";
import { type ChatEnv, ownerOf, requireChatOn, teamGuards } from "@/lib/ai-chat/routes/guards";
import {
  acceptNotice,
  assertSelectable,
  noticeAccepted,
  selectableModels,
} from "@/lib/ai-chat/settings-store";
import { NOTICE_VERSION, personNotice } from "@/lib/ai-chat/terms";
import {
  deleteThread,
  listThreads,
  readThread,
  updateThread,
} from "@/lib/ai-chat/thread-store";
import { visibleParts } from "@/lib/ai-chat/visible-parts";
import { areasOf } from "@/lib/ai-chat/tools";
import { runTurn } from "@/lib/ai-chat/turn";
import { abortTurn, releaseStaleTurn, requestStop } from "@/lib/ai-chat/turn-lock";
import { listCatalog } from "@/lib/ai/catalog";
import { monthlyMessageLimit, monthlyMessagesUsed } from "@/lib/ai/usage-store";
import { getEnv } from "@/lib/env";
import { openFile } from "@/lib/files";
import { attachmentHeader } from "@/lib/files/types";
import {
  type AiChatConfig,
  type AiMessageItem,
  aiNoticeSchema,
  type AiThreadDetail,
  type AiThreadItem,
  type AiThreadList,
  aiThreadQuerySchema,
  aiThreadsQuerySchema,
  type AiAttachment,
  attachmentParamSchema,
  chatRequestSchema,
  updateAiThreadSchema,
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

chatRoutes.post(
  "/api/ai/notice",
  zValidator("json", aiNoticeSchema, validationError),
  async (c) => {
    if (c.req.valid("json").version !== NOTICE_VERSION) {
      throw new TenantRuleError(
        409,
        "AI_STALE_NOTICE",
        "O aviso foi atualizado. Recarregue a página e leia a versão nova.",
      );
    }
    await acceptNotice(ownerOf(c), clientKey(c));

    return c.json({ ok: true });
  },
);

chatRoutes.get(
  "/api/ai/threads",
  zValidator("query", aiThreadsQuerySchema, validationError),
  async (c) => c.json<AiThreadList>(await listThreads(ownerOf(c), c.req.valid("query"))),
);

const toMessage = (
  row: AiMessageRow,
  labels: Map<string, string>,
  sources: boolean,
): AiMessageItem => ({
  id: row.id,
  seq: row.seq,
  role: row.role,
  parts: visibleParts(row.parts, { sources }),
  status: row.status,
  errorCode: row.errorCode,
  modelLabel: row.model ? (labels.get(row.model) ?? null) : null,
  createdAt: row.createdAt.toISOString(),
});

chatRoutes.get(
  "/api/ai/threads/:id",
  validId,
  zValidator("query", aiThreadQuerySchema, validationError),
  async (c) => {
    const owner = ownerOf(c);
    const { id } = c.req.valid("param");
    await releaseStaleTurn(owner, id);

    const [found, catalog] = await Promise.all([
      readThread(owner, id, c.req.valid("query").before),
      listCatalog(),
    ]);
    const labels = labelsByRef(catalog);
    const sources = areasOf(c.get("aiSetting"), c.get("permissions")).includes("conhecimento");

    return c.json<AiThreadDetail>({
      thread: {
        ...found.thread,
        writable:
          found.thread.status === "active" &&
          !found.full &&
          (found.agentId === null || turnComposer() !== null),
      },
      messages: found.messages.map((row) => toMessage(row, labels, sources)),
      nextBefore: found.nextBefore,
      activeTurn: found.thread.activeTurn,
    });
  },
);

chatRoutes.patch(
  "/api/ai/threads/:id",
  validId,
  zValidator("json", updateAiThreadSchema, validationError),
  async (c) => {
    const changes = c.req.valid("json");

    if (changes.modelId) {
      if (!c.get("aiSetting").modelChoiceEnabled) {
        throw new TenantRuleError(
          403,
          "AI_MODEL_CHOICE_DISABLED",
          "Nesta organização, quem administra escolhe o modelo.",
        );
      }
      await assertSelectable(c.get("tenant").id, changes.modelId);
    }

    return c.json<{ thread: AiThreadItem }>({
      thread: await updateThread(ownerOf(c), c.req.valid("param").id, changes),
    });
  },
);

chatRoutes.delete("/api/ai/threads/:id", validId, async (c) => {
  abortTurn(await deleteThread(ownerOf(c), c.req.valid("param").id));

  return c.json({ ok: true });
});

chatRoutes.post(
  "/api/ai/threads/:id/stop",
  validId,
  async (c) => c.json({ stopped: await requestStop(ownerOf(c), c.req.valid("param").id) }),
);

// --- Anexos (AC9) -------------------------------------------------------------------------------

const uploadRateLimit = rateLimit({
  name: "ai-attachment",
  limit: ATTACHMENT_UPLOADS_PER_WINDOW,
  windowMs: 10 * MINUTE,
  key: (c) => c.get("user").id,
});

chatRoutes.post("/api/ai/threads/:id/attachments", uploadRateLimit, validId, async (c) => {
  // Nada da pessoa é guardado antes de ela ler o que acontece com o que manda.
  if (!(await noticeAccepted(ownerOf(c)))) throw noticeRequired();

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

/**
 * Por pessoa, não por IP. A falha 5xx **também** conta: os erros previstos antes do stream já chamaram
 * o provedor.
 */
const messageRateLimit = rateLimit({
  name: "ai-chat",
  limit: () => getEnv().AI_RATE_PER_MIN,
  windowMs: MINUTE,
  key: (c) => c.get("user").id,
  refundOnError: false,
  refusal: { error: "Espere um instante.", code: "AI_RATE_LIMITED" },
});

/** Ordem das travas em `spec-modelo.md`: da mais barata à mais cara, e nenhuma escreve antes da última. */
chatRoutes.post(
  "/api/ai/chat",
  async (c, next) => {
    if (!(await noticeAccepted(ownerOf(c)))) throw noticeRequired();
    await next();
  },
  messageRateLimit,
  zValidator("json", chatRequestSchema, validationError),
  async (c) => {
    const request = c.req.valid("json");
    const max = getEnv().AI_MAX_INPUT_CHARS;
    if (request.message && request.message.text.length > max) {
      throw new TenantRuleError(400, "AI_MESSAGE_TOO_LONG", `Use até ${max} caracteres.`);
    }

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
