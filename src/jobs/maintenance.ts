import { and, inArray, lt, sql } from "drizzle-orm";
import { pruneRateLimitBuckets } from "@/api/rate-limit-postgres";
import { getDb } from "@/db";
import { withPlatformScope } from "@/db/rls";
import {
  auditLog,
  channelEvent,
  emailMessages,
  paymentEvent,
  portalSession,
  portalVerification,
  session,
  verification,
} from "@/db/schema";
import { closeStaleUsage, pruneUsage } from "@/lib/ai/usage-store";
import { pruneLoginThrottle } from "@/lib/auth/login-throttle-store";
import { prunePhoneVerifications } from "@/lib/phone/requests";
import { loadSettings } from "@/lib/billing/settings";
import { getEnv } from "@/lib/env";
import { pruneAgentRuns } from "@/lib/lgpd/agent-data";
import { pruneAiData } from "@/lib/lgpd/ai-data";
import { deleteOldExportRecords, pruneExports } from "@/lib/lgpd/export";
import { pruneConnections } from "@/lib/lgpd/mcp-data";
import { pruneToolApprovals, pruneToolCalls, pruneToolConfirmations } from "@/lib/lgpd/tool-data";

/** Prazos de retenção. A tabela com a base legal de cada um está em `docs/context/lgpd.md`. */
export const EMAIL_MESSAGE_RETENTION_DAYS = 180;
export const PAYMENT_EVENT_RETENTION_DAYS = 90;
// `channel_event`: `CHANNEL_EVENT_RETENTION_DAYS` em `src/lib/env.ts` (padrão 30).

const DAY_MS = 86_400_000;

const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * DAY_MS);

/**
 * `maintenance.prune` (cron diário): apaga o que passou do prazo de retenção.
 *
 * - `payment_event` já tratado (processado, ignorado ou duplicado) há mais de 90 dias;
 * - `channel_event` já tratado (processado, ignorado ou falho) há mais de
 *   `CHANNEL_EVENT_RETENTION_DAYS` (padrão 30); o pendente fica para reprocessar;
 * - `email_message` com mais de 180 dias;
 * - sessões vencidas da equipe e do portal, e `verification`/`portal_verification` vencidos;
 * - exportações de dados (arquivo e registro) vencidas;
 * - `audit_log` mais antigo que `platform_setting.audit_retention_days` (padrão 365);
 * - buckets vencidos de rate limit e contadores vencidos do bloqueio de login;
 * - pedidos de verificação de telefone encerrados há mais de 30 dias (o link vencido volta a
 *   esperar a liberação);
 * - `ai_usage` com mais de `AI_USAGE_RETENTION_DAYS` (padrão 400); a linha aberta por um processo que
 *   caiu é fechada antes (`AI_INTERRUPTED`), com o custo do pior caso;
 * - conversas com o assistente (`ai_thread` e as mensagens) sem mensagem nova há mais de
 *   `AI_THREAD_RETENTION_DAYS` (padrão 180; 0 desliga);
 * - conexões de assistentes (MCP): autorização não concluída em 10 minutos, conexão desligada há mais de
 *   90 dias, concessões vencidas ou órfãs e aplicativo de registro dinâmico sem conexão em 24 h;
 * - `tool_call` (chamadas de ferramenta, sem conteúdo) com mais de `TOOL_CALL_RETENTION_DAYS` (padrão 90);
 * - execuções de agentes: o conteúdo com mais de `AGENT_RUN_CONTENT_RETENTION_DAYS` (padrão 30) e o
 *   registro com mais de `AGENT_RUN_RETENTION_DAYS` (padrão 90);
 * - `tool_confirmation` e `tool_approval` (confirmações e pedidos de exclusão dos assistentes, só ids e
 *   hashes) vencidos há mais de um dia.
 *
 * Faturas (5 anos) e `consent_log` (prova de consentimento) nunca passam por aqui.
 * Idempotente: rodar duas vezes seguidas não apaga nada a mais.
 */
export async function pruneOldData(now = new Date()) {
  const { auditRetentionDays } = await loadSettings();
  const channelEventDays = getEnv().CHANNEL_EVENT_RETENTION_DAYS;

  const emailRows = await getDb()
    .delete(emailMessages)
    .where(
      lt(
        emailMessages.createdAt,
        sql`${daysAgo(now, EMAIL_MESSAGE_RETENTION_DAYS).toISOString()}::timestamptz`,
      ),
    )
    .returning({ id: emailMessages.id });

  // `payment_event` e `audit_log` têm RLS e linhas sem tenant: só o escopo de plataforma alcança.
  const platform = await withPlatformScope("maintenance: retenção", async (tx) => {
    const events = await tx
      .delete(paymentEvent)
      .where(
        and(
          inArray(paymentEvent.status, ["processed", "ignored", "duplicate"]),
          lt(
            paymentEvent.receivedAt,
            sql`${daysAgo(now, PAYMENT_EVENT_RETENTION_DAYS).toISOString()}::timestamptz`,
          ),
        ),
      )
      .returning({ id: paymentEvent.id });

    const channelEvents = await tx
      .delete(channelEvent)
      .where(
        and(
          inArray(channelEvent.status, ["processed", "ignored", "failed"]),
          lt(
            channelEvent.receivedAt,
            sql`${daysAgo(now, channelEventDays).toISOString()}::timestamptz`,
          ),
        ),
      )
      .returning({ id: channelEvent.id });

    const audits = await tx
      .delete(auditLog)
      .where(
        lt(
          auditLog.createdAt,
          sql`${daysAgo(now, auditRetentionDays).toISOString()}::timestamptz`,
        ),
      )
      .returning({ id: auditLog.id });

    return {
      paymentEvents: events.length,
      channelEvents: channelEvents.length,
      auditLogs: audits.length,
    };
  });

  const stamp = sql`${now.toISOString()}::timestamptz`;
  const sessions = await getDb()
    .delete(session)
    .where(lt(session.expiresAt, stamp))
    .returning({ id: session.id });
  const portalSessions = await getDb()
    .delete(portalSession)
    .where(lt(portalSession.expiresAt, stamp))
    .returning({ id: portalSession.id });
  const verifications = await getDb()
    .delete(verification)
    .where(lt(verification.expiresAt, stamp))
    .returning({ id: verification.id });
  const portalVerifications = await getDb()
    .delete(portalVerification)
    .where(lt(portalVerification.expiresAt, stamp))
    .returning({ id: portalVerification.id });

  return {
    emailMessages: emailRows.length,
    ...platform,
    sessions: sessions.length,
    portalSessions: portalSessions.length,
    verifications: verifications.length,
    portalVerifications: portalVerifications.length,
    exportFiles: await pruneExports(now),
    exportRecords: await deleteOldExportRecords(now),
    rateLimitBuckets: await pruneRateLimitBuckets(now),
    loginThrottles: await pruneLoginThrottle(now),
    phoneVerifications: await prunePhoneVerifications(now),
    aiUsageClosed: await closeStaleUsage(now),
    aiUsage: await pruneUsage(now),
    aiThreads: await pruneAiData(now),
    mcpConnections: await pruneConnections(now),
    toolCalls: await pruneToolCalls(now),
    agentRuns: await pruneAgentRuns(now),
    toolConfirmations: await pruneToolConfirmations(now),
    toolApprovals: await pruneToolApprovals(now),
  };
}

export async function handleMaintenancePrune() {
  await pruneOldData();
}
