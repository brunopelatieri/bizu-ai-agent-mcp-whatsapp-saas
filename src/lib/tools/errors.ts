import { fail, refused } from "@/lib/tools/outcome";
import type { Outcome } from "@/lib/tools/types";

/**
 * A tabela única que traduz o erro para o modelo. Código estável, uma mensagem e uma dica do que fazer.
 * Do corpo da API só passam `code` e `error`, e de falha interna não passa nada.
 */

type Entry = { kind: "refused" | "error"; mensagem: string; dica: string };

const TABLE = {
  entrada_invalida: {
    kind: "error",
    mensagem: "Um dos dados enviados não é aceito.",
    dica: "Corrija o campo indicado e chame de novo.",
  },
  conta_pendente: {
    kind: "refused",
    mensagem: "A conta da pessoa tem uma pendência.",
    dica: "A pessoa precisa resolver isso na tela do sistema. Não repita a chamada.",
  },
  sem_permissao: {
    kind: "refused",
    mensagem: "A pessoa não tem permissão para isto.",
    dica: "Não tente outro caminho. Diga que quem administra a organização pode liberar.",
  },
  organizacao_bloqueada: {
    kind: "refused",
    mensagem: "A organização não permite isto agora.",
    dica: "Diga o motivo à pessoa. Não repita a chamada.",
  },
  limite_do_plano: {
    kind: "refused",
    mensagem: "O plano da organização não permite.",
    dica: "Não repita a chamada: a decisão é do proprietário da organização.",
  },
  limite_de_chamadas: {
    kind: "refused",
    mensagem: "Muitas chamadas em pouco tempo.",
    dica: "Espere e tente depois.",
  },
  confirmacao_pendente: {
    kind: "refused",
    mensagem: "Nada foi alterado ainda: falta a confirmação.",
    dica: "Mostre o resumo à pessoa. Só se ela aceitar, chame de novo com os mesmos dados e este código em confirmacao.",
  },
  confirmacao_invalida: {
    kind: "refused",
    mensagem: "Este código não vale. Nada foi alterado.",
    dica: "Chame de novo sem confirmacao para receber um resumo e um código novos, e mostre o resumo à pessoa.",
  },
  aguardando_decisao: {
    kind: "refused",
    mensagem: "Já há um pedido esperando a decisão da pessoa. Nada foi alterado.",
    dica: "Um pedido por vez. Depois da decisão, chame de novo se ainda fizer sentido.",
  },
  cancelado_pela_pessoa: {
    kind: "refused",
    mensagem: "A pessoa não confirmou. Nada foi alterado.",
    dica: "Não repita o pedido, a menos que a pessoa peça.",
  },
  pedido_vencido: {
    kind: "refused",
    mensagem: "O prazo para confirmar acabou. Nada foi alterado.",
    dica: "Se a pessoa ainda quiser, faça o pedido de novo.",
  },
  desfecho_desconhecido: {
    kind: "error",
    mensagem: "Não foi possível confirmar se a alteração foi feita.",
    dica: "Não repita. Diga à pessoa para conferir o registro.",
  },
  aprovacao_pendente: {
    kind: "refused",
    mensagem: "Nada foi excluído: falta a aprovação da pessoa.",
    dica: "Mostre o resumo e diga onde aprovar. Só a pessoa aprova, na tela; você não. Não repita a chamada até ela dizer que decidiu.",
  },
  aprovacao_recusada: {
    kind: "refused",
    mensagem: "A pessoa recusou a exclusão, ou o pedido venceu. Nada foi excluído.",
    dica: "Não insista. Se a pessoa quiser mesmo excluir, peça de novo depois de 10 minutos, ou ela exclui na tela.",
  },
  pedidos_demais: {
    kind: "refused",
    mensagem: "Já há pedidos de exclusão demais esperando a pessoa.",
    dica: "A pessoa precisa decidir os que estão na tela antes de um novo.",
  },
  exclusao_falhou: {
    kind: "error",
    mensagem: "A pessoa aprovou, mas a exclusão foi recusada pelo sistema. Nada foi excluído.",
    dica: "Leia o registro de novo e diga à pessoa o que aconteceu.",
  },
  exclusao_sem_desfecho: {
    kind: "error",
    mensagem: "Desfecho desconhecido: a exclusão pode ter sido feita ou não.",
    dica: "Confira o registro. Não peça a exclusão de novo.",
  },
  nao_encontrado: {
    kind: "error",
    mensagem: "Não encontrado.",
    dica: "Liste de novo para obter o id certo. Nunca invente um id.",
  },
  conflito: {
    kind: "error",
    mensagem: "O estado atual não permite isto.",
    dica: "Leia o registro de novo antes de decidir.",
  },
  resposta_grande_demais: {
    kind: "error",
    mensagem: "A resposta não cabe aqui.",
    dica: "Use filtros ou uma página menor, ou oriente a pessoa a abrir a tela.",
  },
  tempo_esgotado: {
    kind: "error",
    mensagem: "O sistema demorou demais para responder.",
    dica: "Tente uma vez mais. Se era uma alteração, confira antes se ela já foi feita.",
  },
  erro_interno: {
    kind: "error",
    mensagem: "Não foi possível concluir agora.",
    dica: "Tente mais tarde. Se era uma alteração, confira antes se ela já foi feita.",
  },
} as const satisfies Record<string, Entry>;

export type ToolErrorCode = keyof typeof TABLE;

export function toolError(code: ToolErrorCode, extra: Record<string, unknown> = {}): Outcome {
  const { kind, mensagem, dica } = TABLE[code];
  return (kind === "refused" ? refused : fail)(code, { mensagem, dica, ...extra });
}

/** O desfecho lido de volta de um registro, que só guarda o código. Código de conflito vem da API. */
export const failureOf = (code: string | null): Outcome =>
  code !== null && !Object.hasOwn(TABLE, code)
    ? fail(code, { mensagem: TABLE.conflito.mensagem, dica: TABLE.conflito.dica })
    : toolError((code ?? "erro_interno") as ToolErrorCode);

const BY_API_CODE: Record<string, ToolErrorCode> = {
  EMAIL_NOT_VERIFIED: "conta_pendente",
  PHONE_UNVERIFIED: "conta_pendente",
  PLATFORM_2FA_REQUIRED: "conta_pendente",
  TENANT_SUSPENDED: "organizacao_bloqueada",
  TENANT_READ_ONLY: "organizacao_bloqueada",
  TENANT_2FA_REQUIRED: "organizacao_bloqueada",
  PLAN_LIMIT_REACHED: "limite_do_plano",
};

const BY_STATUS: Record<number, ToolErrorCode> = {
  401: "conta_pendente",
  402: "limite_do_plano",
  403: "sem_permissao",
  404: "nao_encontrado",
  408: "tempo_esgotado",
  409: "conflito",
  429: "limite_de_chamadas",
};

/** Conflito cujo texto traz o nome de alguém. O nome só sai marcado, nas consultas. */
const NAMES_SOMEONE = ["ALREADY_ASSIGNED"];

const API_CODE = /^[A-Z][A-Z0-9_]{2,60}$/;
// Todo recurso fora do plano recusa com este final, seja qual for o módulo.
const NOT_IN_PLAN = /_NOT_IN_PLAN$/;

/** A resposta de erro da API, traduzida. */
export function apiFailure(status: number, body: unknown): Outcome {
  if (status < 400 || status >= 500) return toolError("erro_interno");

  const { code, error } = (body ?? {}) as { code?: unknown; error?: unknown };
  const known = typeof code === "string" && API_CODE.test(code) ? code : null;
  const motivo = typeof error === "string" && error ? { motivo: error.slice(0, 300) } : {};
  const byCode = known && (NOT_IN_PLAN.test(known) ? "limite_do_plano" : BY_API_CODE[known]);
  const mapped = byCode || BY_STATUS[status] || "entrada_invalida";

  // O conflito leva o código da própria API: é ele que diz o que fazer.
  if (mapped === "conflito" && known) {
    const { mensagem, dica } = TABLE.conflito;
    const named = NAMES_SOMEONE.includes(known) ? { motivo: "A conversa já tem outro atendente." } : motivo;
    return fail(known.toLowerCase(), { mensagem, dica, ...named });
  }
  return toolError(mapped, motivo);
}
