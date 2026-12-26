/** Limites fixos do chat. Os que mudam por instalação estão em `src/lib/env.ts` (`AI_*`). */

/** O texto vai até 8.000 caracteres; o resto do corpo é um id e um enum. */
export const CHAT_BODY_MAX_BYTES = 64 * 1024;

export const MAX_TURNS_PER_PERSON = 2;
/** O cliente, no portal. */
export const MAX_TURNS_PER_PORTAL_USER = 1;

export const THREAD_MAX_MESSAGES = 500;

/** Continuações que uma mensagem da pessoa rende. Sem o teto, uma vaga do plano renderia turnos sem fim. */
export const MAX_CONTINUES = 5;

/** Chamadas de ferramenta por mensagem da pessoa. Os passos têm teto próprio (`AI_MAX_STEPS`). */
export const MAX_TOOL_CALLS = 16;
/**
 * O que as ferramentas de uma mensagem devolvem ao modelo, somado (cerca de 37 mil tokens). Tudo é reenviado
 * a cada passo, e o teto de gasto do turno só age entre um passo e outro.
 */
export const MAX_TOOL_OUTPUT_BYTES = 128 * 1024;

/** Cliques nos cartões de confirmação, por pessoa. */
export const DECISIONS_PER_MINUTE = 30;

export const HISTORY_MAX_MESSAGES = 40;
export const HISTORY_MAX_TOKENS = 48_000;
/** Parte da janela do modelo que o histórico pode ocupar. */
export const HISTORY_CONTEXT_SHARE = 0.6;

export const THREADS_PAGE = 30;
export const MESSAGES_PAGE = 50;

/** De quanto em quanto tempo o turno procura um pedido de parada feito em outro processo. */
export const TURN_POLL_MS = 2_000;

/** Folga sobre `AI_TURN_TIMEOUT_S` antes de um turno contar como abandonado. */
export const TURN_STALE_GRACE_S = 30;

/** Teto de páginas dos PDFs de uma mensagem, somadas (decisão do proprietário, 2026-12-25). */
export const ATTACHMENT_PDF_PAGES_MAX = 20;
/** Custo de entrada de cada anexo (AC0): a régua de bytes por token não mede imagem nem PDF. */
export const ATTACHMENT_IMAGE_TOKENS = 5_000;
export const ATTACHMENT_PDF_PAGE_TOKENS = 4_600;
/** Envios de anexo por pessoa a cada 10 minutos. */
export const ATTACHMENT_UPLOADS_PER_WINDOW = 40;
