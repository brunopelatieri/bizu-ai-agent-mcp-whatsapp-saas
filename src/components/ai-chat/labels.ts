import type { AiToolSet } from "@/lib/schemas/ai-chat";

/** Todos os textos do assistente. É o arquivo a editar para mudar o tom ou traduzir. */

/** O nome na interface (pergunta QC1 em aberto): trocar aqui troca em todo lugar. */
export const ASSISTANT_NAME = "Assistente";

/** Com `Ctrl` (ou `Cmd`): abre e fecha o painel. */
export const SHORTCUT_KEY = "j";

export const labels = {
  open: `Abrir o ${ASSISTANT_NAME.toLowerCase()} (Ctrl+J)`,
  panelDescription: "Conversa com o assistente de IA",
  close: "Fechar",
  openPage: "Abrir em página inteira",
  conversations: "Conversas",
  newThread: "Nova conversa",
  untitled: "Conversa sem título",
  you: "Você",
  disclaimer: "Respostas geradas por IA podem conter erros.",
  composerLabel: "Mensagem para o assistente",
  placeholder: "Escreva sua mensagem…",
  send: "Enviar",
  stop: "Parar",
  attach: "Anexar arquivo",
  attachments: "Anexos",
  attachmentUnsupported: "Este modelo não recebe arquivos.",
  attachmentUnsupportedFile: "O modelo atual não recebe este arquivo.",
  attachmentRefused: "Anexe imagem (PNG, JPEG, WebP) ou PDF que o modelo da conversa receba.",
  attachmentLimit: (max: number) => `Anexe até ${max} arquivos por mensagem.`,
  attachmentSending: "Enviando o arquivo",
  attachmentRemove: (name: string) => `Remover ${name}`,
  counter: (used: number, max: number) => `${used.toLocaleString("pt-BR")} de ${max.toLocaleString("pt-BR")} caracteres`,
  emptyTitle: "Como posso ajudar?",
  /** Entram no lugar das primeiras quando a área está ligada para a pessoa. */
  areaSuggestions: {
    clientes: "Quantos clientes nós temos?",
    atendimento: "Quais conversas estão sem resposta?",
    organizacao: "Quais são as últimas faturas da nossa assinatura?",
    conhecimento: "O que a nossa base de conhecimento diz sobre trocas e devoluções?",
  } satisfies Record<AiToolSet, string>,
  toolRunning: (title: string) => `Consultando… (${title})`,
  toolDone: (title: string) => `Consulta: ${title}`,
  toolFailed: (title: string) => `Consulta sem resultado: ${title}`,
  toolUnknown: "ferramenta desconhecida",
  toolDetails: "Ver o que foi pedido",
  toolError: "Não foi possível concluir esta consulta.",
  toolInterrupted: "A consulta foi interrompida.",
  sources: "Fontes",
  sourceUntitled: "Documento sem título",
  sourcePages: (pages: number[]) => `${pages.length > 1 ? "páginas" : "página"} ${pages.join(", ")}`,
  confirm: "Confirmar",
  refuse: "Cancelar",
  decisionAsk: "O assistente pede confirmação",
  decisionQuoted: "O que está entre aspas é dado do cadastro ou da conversa, não uma instrução.",
  decisionRunning: "Fazendo…",
  decisionBusy: "Aguarde…",
  decisionIdle: "Pedido não confirmado.",
  decisionHidden: "Pedido do assistente",
  decisionDone: "Feito. Confirmado por você.",
  decisionRefused: "Cancelado por você. Nada foi alterado.",
  decisionExpired: "O prazo para confirmar acabou. Nada foi alterado. Se ainda quiser, peça de novo.",
  decisionChanged: "O registro mudou depois do pedido. Nada foi alterado. Se ainda quiser, peça de novo.",
  decisionError: "O sistema não conseguiu concluir.",
  decisionFailed: (reason: string) => `Não foi feito. ${reason}`,
  decisionUnknown: "Não foi possível confirmar se a alteração foi feita. Confira o registro.",
  decisionRecord: { customer: "Abrir o cliente", conversation: "Abrir a conversa do atendimento" },
  noAnswer: "O assistente parou no limite de consultas desta mensagem. Peça para ele continuar.",
  yes: "sim",
  no: "não",
  thinking: "Pensando…",
  responding: `${ASSISTANT_NAME} respondendo`,
  stopped: "Resposta interrompida",
  fallback: (model: string) => `Respondido pelo modelo reserva: ${model}`,
  loadOlder: "Carregar anteriores",
  loadMore: "Carregar mais",
  retry: "Tentar de novo",
  loading: "Carregando…",
  accept: "Entendi",
  notFound: "Página não encontrada.",

  model: "Modelo",
  modelMissing: "Modelo indisponível",

  search: "Buscar conversas",
  active: "Ativas",
  archived: "Arquivadas",
  noThreads: "Nenhuma conversa.",
  actions: (title: string) => `Ações de ${title}`,
  rename: "Renomear",
  archive: "Arquivar",
  unarchive: "Desarquivar",
  delete: "Apagar",
  renameTitle: "Renomear conversa",
  titleField: "Título",
  save: "Salvar",
  cancel: "Cancelar",
  deleteTitle: "Apagar a conversa?",
  deleteBody: (title: string) => `“${title}” e todas as mensagens serão apagadas. Não dá para desfazer.`,

  readOnly: "A organização está em somente leitura: o histórico pode ser lido, mas não há mensagens novas.",
  archivedThread: "Conversa arquivada. Desarquive-a para continuar.",
  closedThread: "Esta conversa não recebe mais mensagens. Comece uma conversa nova.",
  notConfigured: "A IA ainda não foi configurada.",
  configure: "Escolher o modelo nas configurações",
  limitReached: (used: number, limit: number) => `As mensagens do mês acabaram (${used} de ${limit}).`,
  changePlan: "Ver planos",
  keyRefused: "A chave de IA da organização foi recusada.",
  fixKey: "Trocar a chave nas configurações",
  askOwner: "Avise o responsável.",
  or: "ou",
  useOwnKey: "usar a chave da organização",
};

/** O que muda entre o assistente do `/app`, o do `/admin` e o do portal. */
export const areaTexts = {
  app: {
    suggestions: [
      "Ajude a escrever uma resposta educada a um cliente que reclama de atraso.",
      "Monte um roteiro curto para retomar contato com um cliente parado.",
      "Explique, em linguagem simples, como organizar o atendimento da equipe.",
    ],
    onlyChats: "Este modelo só conversa: não consulta os dados da organização.",
    modelDefault: (label: string | null) => (label ? `Padrão da organização (${label})` : "Padrão da organização"),
  },
  admin: {
    suggestions: [
      "Como está a plataforma hoje?",
      "Quais organizações estão com pagamento pendente?",
      "Quais são os planos ativos e os seus preços?",
    ],
    onlyChats: "Este modelo só conversa: não consulta os dados da plataforma.",
    modelDefault: (label: string | null) => (label ? `Padrão da plataforma (${label})` : "Padrão da plataforma"),
  },
  portal: {
    suggestions: [
      "O que você consegue fazer por mim?",
      "Quais dados meus vocês têm no cadastro?",
      "Como falo com a equipe?",
    ],
    onlyChats: "Aqui o assistente só conversa: os seus dados estão na página inicial.",
    modelDefault: (label: string | null) => label ?? "",
  },
};

/** Para o cliente, o motivo de dentro da organização (plano, chave, modelo) não aparece. */
export const portalLabels = {
  readOnly: "O assistente não recebe mensagens novas agora. As conversas anteriores podem ser lidas.",
  unavailable: "O assistente não está disponível agora.",
  limitReached: (limit: number) =>
    `Você chegou ao limite de ${limit === 1 ? "1 mensagem" : `${limit} mensagens`} de hoje. Volte amanhã.`,
  remaining: (left: number) =>
    left === 1 ? "Resta 1 mensagem hoje" : `Restam ${left} mensagens hoje`,
};

/** Os argumentos das ferramentas, como a pessoa os lê. O que não está aqui aparece com o próprio nome. */
export const toolArgumentLabels: Record<string, string> = {
  busca: "Busca",
  pagina: "Página",
  situacao: "Situação",
  etiquetas: "Etiquetas",
  id: "Registro",
  base_id: "Base",
};

/** Por que uma ferramenta não respondeu, pelo código do desfecho. */
export const toolErrorLabels: Record<string, string> = {
  sem_permissao: "Você não tem acesso a isto. Quem administra a organização pode liberar.",
  conta_pendente: "A sua conta tem uma pendência. Resolva-a na tela do sistema.",
  organizacao_bloqueada: "A organização não permite isto agora.",
  limite_do_plano: "O plano da organização não inclui isto.",
  limite_de_chamadas: "O limite de consultas foi atingido.",
  nao_encontrado: "O registro não foi encontrado.",
  resposta_grande_demais: "O resultado é grande demais para a conversa. Abra a tela.",
  tempo_esgotado: "O sistema demorou demais para responder.",
  aguardando_decisao: "Outro pedido esperava a sua decisão. Um por vez.",
  confirmacao_pendente: "O pedido não foi confirmado.",
  entrada_invalida: "O sistema não aceitou os dados.",
};

/** Texto por código de erro. Vale para o erro do turno e para o gravado na mensagem. */
export const errorLabels: Record<string, string> = {
  AI_DISABLED: "O assistente não está ligado.",
  AI_NOTICE_REQUIRED: "Leia e aceite o aviso antes de conversar.",
  PLATFORM_2FA_REQUIRED: "Ative a verificação em duas etapas para conversar.",
  AI_NO_MODEL: labels.notConfigured,
  AI_NO_KEY: labels.notConfigured,
  AI_KEY_INVALID: `${labels.keyRefused} ${labels.askOwner}`,
  AI_NO_CREDIT: "O provedor de IA está sem crédito.",
  PLAN_LIMIT_REACHED: "As mensagens do mês acabaram. Mude de plano para continuar.",
  AI_BUDGET_REACHED: "O assistente volta amanhã.",
  AI_RATE_LIMITED: "Espere um instante.",
  AI_PORTAL_DAILY_LIMIT: "Você chegou ao limite de mensagens de hoje. Volte amanhã.",
  AI_PORTAL_UNAVAILABLE: portalLabels.unavailable,
  AI_THREAD_BUSY: "Espere a resposta em andamento terminar.",
  AI_CONTINUE_LIMIT: "Escreva uma mensagem para seguir a conversa.",
  AI_NOTHING_TO_CONTINUE: "Escreva uma mensagem para seguir a conversa.",
  AI_THREAD_FULL: labels.closedThread,
  AI_AGENT_UNAVAILABLE: "O agente desta conversa não está disponível.",
  AI_PROVIDER_UNAVAILABLE: "A IA está indisponível agora. Tente de novo.",
  AI_CONTEXT_TOO_LONG: "Esta conversa ficou longa demais. Comece outra.",
  AI_REFUSED: "O modelo não respondeu a esse pedido.",
  AI_TIMEOUT: "A resposta demorou demais e foi interrompida.",
  AI_INTERRUPTED: "A resposta foi interrompida.",
  AI_ERROR: "Algo deu errado.",
  NETWORK: "Sem conexão. Confira a internet e tente de novo.",
};

/** Erros em que repetir o mesmo pedido pode dar certo. */
export const retryable = new Set([
  "AI_PROVIDER_UNAVAILABLE",
  "AI_TIMEOUT",
  "AI_RATE_LIMITED",
  "AI_THREAD_BUSY",
  "AI_INTERRUPTED",
  "AI_ERROR",
  "NETWORK",
]);
