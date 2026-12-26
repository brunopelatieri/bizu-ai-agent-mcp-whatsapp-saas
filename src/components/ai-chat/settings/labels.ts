import { ASSISTANT_NAME } from "@/components/ai-chat/labels";
import type { AiActivityItem, AiActivityPeriod, AiToolSet } from "@/lib/schemas/ai-chat";

/** Textos do interruptor do assistente da administração, em `/admin/ia`. */
export const adminSettingsLabels = {
  title: "Assistente da administração",
  on: "Ligado para os proprietários da plataforma.",
  hint: "Consulta o resumo da plataforma, as organizações, os planos e as contas da equipe. Só consulta: não suspende, não bane, não troca plano e não vê os clientes das organizações.",
  needs2fa: "Para ligar e conversar, ative antes a verificação em duas etapas em",
  security: "Segurança",
  notConfigured:
    "Ainda não há modelo pronto para responder. Confira a chave do provedor e o modelo padrão nas outras abas.",
};

/** Textos do assistente do portal, em `/app/configuracoes/ia`. */
export const portalSettingsLabels = {
  title: "Portal do cliente",
  hint: "Um assistente para os clientes ativos, no portal. Ele consulta só o cadastro de quem conversa e não altera nada.",
  privacy: "As conversas são de cada cliente: a equipe não as lê, só vê quantas mensagens foram enviadas.",
  needsTeam: "Enquanto o assistente da organização estiver desligado, o do portal também fica.",
  notConfigured:
    "Ainda não há modelo liberado para o portal pronto para responder. Fale com quem administra a plataforma.",
  enabled: "Oferecer o assistente aos clientes no portal",
  quotaWarning:
    "Pessoas de fora da equipe passam a gastar as mensagens do plano, ou a chave própria da organização. Use os limites abaixo.",
  confirmTitle: "Ligar o assistente para os clientes?",
  instructions: "Instruções para o portal",
  instructionsHint:
    "O assistente pode repetir este texto a qualquer cliente: não coloque senha, chave, preço interno nem informação sigilosa.",
  instructionsExample:
    "Exemplo: atendemos de segunda a sexta, das 9h às 18h. Para trocas, peça que a pessoa fale com a equipe pelo WhatsApp.",
  model: "Modelo do portal",
  modelHint: "Só os modelos que a plataforma liberou para clientes.",
  daily: "Mensagens por cliente, por dia",
  cap: "Mensagens do portal, por mês",
  capHint: "Em branco: sem teto próprio, vale o limite do plano.",
  usage: (used: number, cap: number | null) =>
    cap === null
      ? `Portal do cliente: ${used} mensagens no mês, sem teto próprio.`
      : `Portal do cliente: ${used} de ${cap} mensagens no mês.`,
};

/** Textos de `/app/configuracoes/ia`. */
export const settingsLabels = {
  statusTitle: ASSISTANT_NAME,
  on: "Ligado para a equipe.",
  off: "Desligado.",
  enable: "Ligar",
  disable: "Desligar",
  enabled: "Assistente ligado.",
  disabled: "Assistente desligado.",
  enableHint: "Leia o termo e confirme sua identidade para ligar.",
  accept: "Li e aceito o termo.",
  password: "Sua senha",
  totp: "Código do aplicativo autenticador",
  cancel: "Cancelar",
  acceptedAt: (version: string, date: string) => `Termo ${version} aceito em ${date}.`,
  notInPlan: "Seu plano não inclui o assistente.",
  changePlan: "Ver planos",
  notConfigured: "Ainda não há modelo de IA pronto para responder. Cadastre uma chave própria ou fale com quem administra a plataforma.",
  readOnly: "A organização está em somente leitura: só é possível desligar.",
  limit: (limit: number) => `Limite do plano: ${limit} mensagens por mês.`,

  reachTitle: "O que o assistente alcança",
  reachHint:
    "Cada pessoa só alcança o que já pode ver e fazer no sistema. O assistente não exclui nada e não envia mensagem.",
  reachBasic: "Sempre ligado: plano e uso, equipe, etiquetas, campos e números de WhatsApp.",
  personalData: "Liberar dados pessoais de clientes",
  personalDataHint:
    "O que o assistente consultar nas áreas marcadas com “dados pessoais” é enviado ao provedor de IA, fora do Brasil.",
  personalTag: "dados pessoais",
  areaHints: {
    clientes: "Busca e ficha de clientes, sem telefone nem e-mail.",
    atendimento: "Conversas e mensagens do atendimento.",
    organizacao: "Dados da organização, assinatura, faturas e auditoria.",
    conhecimento: "Trechos dos documentos das bases de conhecimento.",
  } satisfies Record<AiToolSet, string>,
  writes: "Deixar o assistente criar e editar",
  writesHint:
    "Nas áreas marcadas. Cada alteração aparece em um cartão na conversa e só é feita quando a pessoa confirma com um clique.",
  writesTitle: "Deixar o assistente criar e editar?",
  releaseTitle: "Liberar dados pessoais de clientes?",
  release: "Liberar",

  activityTitle: "Atividade do assistente",
  activityHint: "O que o assistente consultou e alterou. O pedido que esperou um clique aparece como “Recusada” até a pessoa confirmar. O que foi perguntado e respondido não aparece aqui.",
  period: "Período",
  periods: {
    "7": "Últimos 7 dias",
    "30": "Últimos 30 dias",
    "90": "Últimos 90 dias",
  } satisfies Record<AiActivityPeriod, string>,
  when: "Quando",
  tool: "Ação",
  outcome: "Resultado",
  outcomes: {
    ok: "Concluída",
    refused: "Recusada",
    error: "Com erro",
    simulated: "Simulada",
  } satisfies Record<AiActivityItem["outcome"], string>,
  noActivity: "Nada neste período.",

  modelTitle: "Modelo e instruções",
  defaultModel: "Modelo padrão",
  platformDefault: "Padrão da plataforma",
  modelChoice: "Deixar cada pessoa escolher o modelo da conversa",
  instructions: "Instruções da organização",
  instructionsHint: "O assistente pode repeti-las a quem conversar com ele: não coloque senha, chave nem informação sigilosa.",
  instructionsExample: "Exemplo: responda sempre de forma cordial e cite o nosso horário, das 9h às 18h.",
  counter: (used: number, max: number) => `${used} de ${max}`,
  save: "Salvar",
  saved: "Configurações salvas.",

  keysTitle: "Chave própria",
  keysHint:
    "Com a chave da organização, o provedor cobra direto de vocês, e as mensagens não gastam o limite do plano.",
  keysEmpty: "Nenhum provedor de IA disponível.",
  keyAbsent: "Sem chave própria: vale a da plataforma, com o limite do plano.",
  keyActive: (last4: string, date: string) => `Em uso, final ${last4}. Testada em ${date}.`,
  keyInvalid: (last4: string) => `Recusada, final ${last4}. Troque ou remova a chave.`,
  keyRefused: (providers: string) =>
    `A chave própria foi recusada (${providers}). As conversas que usam esse provedor estão paradas até você trocar ou remover a chave.`,
  keyActionOf: (action: string, provider: string) => `${action} a chave de ${provider}`,
  keyAdd: "Cadastrar",
  keyReplace: "Trocar",
  keyRemove: "Remover",
  keySave: "Testar e salvar",
  keyField: "Chave do provedor",
  keySaveTitle: (provider: string) => `Chave própria: ${provider}`,
  keySaveHint:
    "A chave é testada no provedor antes de salvar, fica cifrada e não aparece de novo. Confirme sua identidade.",
  keyRemoveTitle: (provider: string) => `Remover a chave de ${provider}?`,
  keyRemoveHint:
    "As conversas voltam a usar a chave da plataforma, se houver, e a gastar o limite do plano. Confirme sua identidade.",
  keySaved: "Chave testada e salva.",
  keyRemoved: "Chave removida.",

  usageTitle: "Uso do mês",
  usageTotal: (used: number, limit: number) => `${used} de ${limit} mensagens`,
  usageHint: "O total é o que conta para o plano. A lista por pessoa inclui as mensagens com a chave própria.",
  person: "Pessoa",
  messages: "Mensagens",
  gone: "Quem saiu da equipe",
  noUsage: "Nenhuma mensagem neste mês.",
};
