import { getEnv } from "@/lib/env";
import type { AiLegalText } from "@/lib/schemas/ai-chat";

/**
 * Termo do owner (aceito ao ligar) e aviso da pessoa (primeiro uso em cada organização), em texto
 * puro. A tela os recebe pela API (`GET /api/ai/settings` e `GET /api/ai/config`) e não importa daqui:
 * assim o módulo sai apagando a pasta.
 *
 * Mudou o sentido do texto? Suba a versão. Termo novo desliga o chat até o owner aceitar de novo; aviso
 * novo volta a aparecer para cada pessoa. São um ponto de partida: quem publica o produto confirma com o
 * jurídico, principalmente a transferência internacional.
 */

const PROVIDERS = "OpenRouter e os fornecedores atrás dele, Anthropic, OpenAI, xAI ou Google";

function retention() {
  const days = getEnv().AI_THREAD_RETENTION_DAYS;

  return days > 0
    ? `até a pessoa apagar ou, no máximo, por ${days} dias sem mensagem nova`
    : "até a pessoa apagar";
}

export const TERMS_VERSION = "2026-12.3";

export const ownerTerms = (): AiLegalText => ({
  version: TERMS_VERSION,
  title: "Termo de uso do assistente de IA",
  paragraphs: [
    `O que a equipe escrever no assistente e as imagens e os PDFs que ela anexar são enviados a um provedor de inteligência artificial (${PROVIDERS}), que processa os dados fora do Brasil.`,
    "Para responder, o assistente consulta dados da organização, e o que ele lê vai junto ao mesmo provedor. Ele alcança só o que a pessoa que pergunta já pode ver, nas áreas que você ligar, além dos dados básicos, que incluem os nomes da equipe. As áreas com dados pessoais de clientes ficam fechadas até você liberá-las nesta tela.",
    "Se você ligar a edição, o assistente também prepara cadastros e alterações nas áreas liberadas. Nada é gravado sozinho: a pessoa vê o que vai mudar e confirma com um clique, e a alteração fica registrada em nome dela, com a marca do assistente. Quem confirma responde pela conferência. Ele não exclui registros nem envia mensagens.",
    "A organização é a controladora dos dados pessoais que a equipe colocar na conversa, inclusive nos anexos, e dos que o assistente consultar, e decide usar o assistente. Oriente a equipe a não escrever nem anexar dado pessoal de clientes sem necessidade.",
    `As conversas são privadas de cada pessoa: nem quem administra a organização as lê. Elas ficam guardadas, com os anexos e os dados consultados, ${retention()}. Quando alguém sai da equipe, as conversas dessa pessoa nesta organização são apagadas.`,
    "As respostas são geradas por IA e podem conter erros. Elas não substituem a conferência de uma pessoa.",
    "As instruções que a organização escrever vão junto de cada mensagem, e o assistente pode repeti-las a quem conversar com ele. Não coloque nelas senha, chave nem informação sigilosa.",
    "Você pode desligar o assistente a qualquer momento nesta tela.",
  ],
});

export const NOTICE_VERSION = "2026-12.3";

export const personNotice = (): AiLegalText => ({
  version: NOTICE_VERSION,
  title: "Antes de conversar com o assistente",
  paragraphs: [
    `O que você escrever e as imagens e os PDFs que anexar são enviados a um provedor de inteligência artificial (${PROVIDERS}), fora do Brasil, para gerar a resposta. Evite dados pessoais que não sejam necessários.`,
    "Quando a organização permite, o assistente consulta por você dados do sistema, só os que você já pode ver, e o que ele lê vai ao mesmo provedor. Quem administra vê quais consultas foram feitas, nunca a conversa.",
    "Quando a organização permite, ele também prepara cadastros e alterações. Nada muda até você confirmar no cartão, e a alteração fica registrada em seu nome. Confira o cartão antes de confirmar.",
    `A conversa fica guardada, com os anexos e os dados consultados, ${retention()}. Só você a lê, e pode apagá-la quando quiser.`,
    "A resposta é gerada por IA e pode conter erros. Confira antes de usar.",
  ],
});

/**
 * O assistente da administração tem termo e aviso próprios: ali quem controla os dados é a plataforma, e
 * o que ele consulta é outra coisa. As versões têm nome próprio: aceitar um nunca vale pelo outro.
 */
export const PLATFORM_TERMS_VERSION = "plataforma-2026-12";

export const platformTerms = (): AiLegalText => ({
  version: PLATFORM_TERMS_VERSION,
  title: "Termo do assistente da administração",
  paragraphs: [
    `O que o proprietário escrever no assistente da administração é enviado a um provedor de inteligência artificial (${PROVIDERS}), que processa os dados fora do Brasil.`,
    "Para responder, ele consulta a administração da plataforma: contagens, organizações, planos e as contas da equipe, com nome e e-mail. O que ele lê vai junto ao mesmo provedor. Os clientes das organizações, as conversas e os telefones não são consultados.",
    "A plataforma é a controladora desses dados pessoais e decide usar o recurso.",
    "Ele só consulta: não suspende, não bane, não troca plano, não edita e não exclui. Só o proprietário da plataforma, com a verificação em duas etapas ligada, conversa com ele.",
    `As conversas são privadas de cada proprietário e ficam guardadas, com os dados consultados, ${retention()}.`,
    "O custo é da plataforma e conta no teto de gasto do dia.",
    "As respostas são geradas por IA e podem conter erros. Elas não substituem a conferência de uma pessoa.",
  ],
});

export const PLATFORM_NOTICE_VERSION = "plataforma-2026-12";

export const platformNotice = (): AiLegalText => ({
  version: PLATFORM_NOTICE_VERSION,
  title: "Antes de conversar com o assistente da administração",
  paragraphs: [
    `O que você escrever e o que o assistente consultar, inclusive nome e e-mail de contas da equipe, são enviados a um provedor de inteligência artificial (${PROVIDERS}), fora do Brasil, para gerar a resposta. Evite dados pessoais que não sejam necessários.`,
    `A conversa fica guardada, com os dados consultados, ${retention()}. Só você a lê, e pode apagá-la quando quiser.`,
    "A resposta é gerada por IA e pode conter erros. Confira antes de usar.",
  ],
});

/**
 * O aviso do cliente no portal, com o nome da organização. Aprovado pelo proprietário da plataforma em
 * 2026-12-26. Mudou o texto? Ponha `APPROVED` em `false` até aprovar o novo: com ele, ninguém liga o
 * assistente do portal e as rotas dele são 404. A versão tem nome próprio: o aceite de outro aviso não vale.
 */
const APPROVED = true;
export const portalNoticeApproved = (): boolean => APPROVED;

export const PORTAL_NOTICE_VERSION = "portal-2026-12";

export const portalNotice = (tenantName: string): AiLegalText => ({
  version: PORTAL_NOTICE_VERSION,
  title: `Antes de conversar com o assistente de ${tenantName}`,
  paragraphs: [
    `Quem responde aqui é um programa de inteligência artificial, e não uma pessoa da equipe de ${tenantName}, que oferece este assistente e responde pelo uso dos seus dados.`,
    `O que você escrever é enviado a um provedor de inteligência artificial (${PROVIDERS}), fora do Brasil, para gerar a resposta. Evite dados pessoais que não sejam necessários.`,
    `Para responder, o assistente pode consultar o seu cadastro em ${tenantName} (nome, e-mail, telefone e situação; do documento, só os dois últimos caracteres), e o que ele lê vai ao mesmo provedor. Ele não vê o cadastro de mais ninguém e não altera nada.`,
    `A conversa fica guardada, com os dados consultados, ${retention()}. A equipe de ${tenantName} não a lê: vê só quantas mensagens foram enviadas. Você pode apagá-la aqui enquanto o assistente estiver disponível; depois disso, peça a exclusão a ${tenantName} ou exclua a sua conta do portal.`,
    `A resposta é gerada por IA e pode conter erros. Confirme com ${tenantName} antes de tomar uma decisão.`,
  ],
});
