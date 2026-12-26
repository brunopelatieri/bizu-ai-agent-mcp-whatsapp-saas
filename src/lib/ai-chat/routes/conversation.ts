import { zValidator } from "@hono/zod-validator";
import type { Context, Env, Hono } from "hono";
import { createMiddleware } from "hono/factory";
import { MINUTE, validationError, validId } from "@/api/guards";
import { clientKey, rateLimit } from "@/api/rate-limit";
import type { AiMessageRow } from "@/db/schema/ai";
import { turnComposer } from "@/lib/ai-chat/composer";
import { noticeRequired } from "@/lib/ai-chat/errors";
import { labelsByRef } from "@/lib/ai-chat/models";
import { acceptNotice, noticeAccepted, noticeVersionOf } from "@/lib/ai-chat/settings-store";
import {
  deleteThread,
  listThreads,
  readThread,
  type ThreadOwner,
  updateThread,
} from "@/lib/ai-chat/thread-store";
import { abortTurn, releaseStaleTurn, requestStop } from "@/lib/ai-chat/turn-lock";
import { type Visible, visibleParts } from "@/lib/ai-chat/visible-parts";
import { listCatalog } from "@/lib/ai/catalog";
import { getEnv } from "@/lib/env";
import {
  type AiMessageItem,
  aiNoticeSchema,
  type AiThreadDetail,
  type AiThreadItem,
  type AiThreadList,
  aiThreadQuerySchema,
  aiThreadsQuerySchema,
  updateAiThreadSchema,
} from "@/lib/schemas/ai-chat";
import { TenantRuleError } from "@/lib/tenant/errors";

/**
 * As rotas de conversa, iguais na equipe (`app.ts`), no `/admin` (`admin.ts`) e no portal (`portal.ts`).
 * **As guardas são de quem monta** e vêm antes: aqui só entra o que depende do dono da conversa, que cada um tira da sessão.
 */
export type ConversationShell<E extends Env> = {
  base: "/api/ai" | "/api/admin/ai" | "/api/portal/ai";
  ownerOf(c: Context<E>): ThreadOwner;
  /** A pessoa alcança a base de conhecimento agora: é o que deixa "Fontes" sair. */
  showsSources(c: Context<E>): boolean;
  /** As ferramentas cujo cartão de confirmação sai inteiro. Ausente: nenhuma. */
  cardsOf?(c: Context<E>): ReadonlySet<string>;
  /** Lança se a pessoa não pode escolher este modelo. Sem ela, a conversa não se altera: não há `PATCH`. */
  assertModel?(c: Context<E>, modelId: string): Promise<void>;
  /** O código de erro da mensagem, como sai na API. Padrão: o gravado. */
  shownCode?(code: string | null): string | null;
};

const toMessage = (
  row: AiMessageRow,
  labels: Map<string, string>,
  { errorCode, ...visible }: Visible & { errorCode: string | null },
): AiMessageItem => ({
  id: row.id,
  seq: row.seq,
  role: row.role,
  parts: visibleParts(row.parts, visible),
  status: row.status,
  errorCode,
  modelLabel: row.model ? (labels.get(row.model) ?? null) : null,
  createdAt: row.createdAt.toISOString(),
});

export function mountConversation<E extends Env>(
  routes: Hono<E>,
  shell: ConversationShell<E>,
) {
  const { base, assertModel, shownCode = (code) => code } = shell;
  // O Hono não prova que o contexto de uma rota com validador ainda é o de `E`; ele é o mesmo objeto.
  const own = (c: unknown) => c as Context<E>;
  const ownerOf = (c: unknown) => shell.ownerOf(own(c));

  routes.post(
    `${base}/notice`,
    zValidator("json", aiNoticeSchema, validationError),
    async (c) => {
      const owner = ownerOf(c);
      if (c.req.valid("json").version !== noticeVersionOf(owner)) {
        throw new TenantRuleError(
          409,
          "AI_STALE_NOTICE",
          "O aviso foi atualizado. Recarregue a página e leia a versão nova.",
        );
      }
      await acceptNotice(owner, clientKey(c));

      return c.json({ ok: true });
    },
  );

  routes.get(
    `${base}/threads`,
    zValidator("query", aiThreadsQuerySchema, validationError),
    async (c) => c.json<AiThreadList>(await listThreads(ownerOf(c), c.req.valid("query"))),
  );

  routes.get(
    `${base}/threads/:id`,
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
      const visible = { sources: shell.showsSources(own(c)), cards: shell.cardsOf?.(own(c)) };

      return c.json<AiThreadDetail>({
        thread: {
          ...found.thread,
          writable:
            found.thread.status === "active" &&
            !found.full &&
            (found.agentId === null || turnComposer() !== null),
        },
        messages: found.messages.map((row) =>
          toMessage(row, labels, { ...visible, errorCode: shownCode(row.errorCode) }),
        ),
        nextBefore: found.nextBefore,
        activeTurn: found.thread.activeTurn,
      });
    },
  );

  if (assertModel) {
    routes.patch(
      `${base}/threads/:id`,
      validId,
      zValidator("json", updateAiThreadSchema, validationError),
      async (c) => {
        const changes = c.req.valid("json");
        if (changes.modelId) await assertModel(own(c), changes.modelId);

        return c.json<{ thread: AiThreadItem }>({
          thread: await updateThread(ownerOf(c), c.req.valid("param").id, changes),
        });
      },
    );
  }

  routes.delete(`${base}/threads/:id`, validId, async (c) => {
    abortTurn(await deleteThread(ownerOf(c), c.req.valid("param").id));

    return c.json({ ok: true });
  });

  routes.post(`${base}/threads/:id/stop`, validId, async (c) =>
    c.json({ stopped: await requestStop(ownerOf(c), c.req.valid("param").id) }),
  );
}

/** Nada da pessoa é gravado nem enviado antes de ela ler o que acontece com o que escreve. */
export const requireNotice = <E extends Env>(ownerOf: (c: Context<E>) => ThreadOwner) =>
  createMiddleware<E>(async (c, next) => {
    if (!(await noticeAccepted(ownerOf(c)))) throw noticeRequired();
    await next();
  });

/**
 * Por pessoa, não por IP. A falha 5xx **também** conta: os erros previstos antes do stream já chamaram o
 * provedor.
 */
export const messageRateLimit = (name: string, key: (c: Context) => string) =>
  rateLimit({
    name,
    limit: () => getEnv().AI_RATE_PER_MIN,
    windowMs: MINUTE,
    key,
    refundOnError: false,
    refusal: { error: "Espere um instante.", code: "AI_RATE_LIMITED" },
  });

/** Um só para a equipe e o `/admin`: é a mesma pessoa. */
export const staffRateLimit = messageRateLimit("ai-chat", (c) => c.get("user").id);

export function assertMessageLength(text: string | undefined) {
  const max = getEnv().AI_MAX_INPUT_CHARS;
  if (text && text.length > max) {
    throw new TenantRuleError(400, "AI_MESSAGE_TOO_LONG", `Use até ${max} caracteres.`);
  }
}
