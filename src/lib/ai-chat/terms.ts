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

export const TERMS_VERSION = "2026-12.2";

export const ownerTerms = (): AiLegalText => ({
  version: TERMS_VERSION,
  title: "Termo de uso do assistente de IA",
  paragraphs: [
    `O que a equipe escrever no assistente e as imagens e os PDFs que ela anexar são enviados a um provedor de inteligência artificial (${PROVIDERS}), que processa os dados fora do Brasil.`,
    "Para responder, o assistente consulta dados da organização, e o que ele lê vai junto ao mesmo provedor. Ele alcança só o que a pessoa que pergunta já pode ver, nas áreas que você ligar, além dos dados básicos, que incluem os nomes da equipe. As áreas com dados pessoais de clientes ficam fechadas até você liberá-las nesta tela.",
    "A organização é a controladora dos dados pessoais que a equipe colocar na conversa, inclusive nos anexos, e dos que o assistente consultar, e decide usar o assistente. Oriente a equipe a não escrever nem anexar dado pessoal de clientes sem necessidade.",
    `As conversas são privadas de cada pessoa: nem quem administra a organização as lê. Elas ficam guardadas, com os anexos e os dados consultados, ${retention()}. Quando alguém sai da equipe, as conversas dessa pessoa nesta organização são apagadas.`,
    "As respostas são geradas por IA e podem conter erros. Elas não substituem a conferência de uma pessoa.",
    "As instruções que a organização escrever vão junto de cada mensagem, e o assistente pode repeti-las a quem conversar com ele. Não coloque nelas senha, chave nem informação sigilosa.",
    "Você pode desligar o assistente a qualquer momento nesta tela.",
  ],
});

export const NOTICE_VERSION = "2026-12.2";

export const personNotice = (): AiLegalText => ({
  version: NOTICE_VERSION,
  title: "Antes de conversar com o assistente",
  paragraphs: [
    `O que você escrever e as imagens e os PDFs que anexar são enviados a um provedor de inteligência artificial (${PROVIDERS}), fora do Brasil, para gerar a resposta. Evite dados pessoais que não sejam necessários.`,
    "Quando a organização permite, o assistente consulta por você dados do sistema, só os que você já pode ver, e o que ele lê vai ao mesmo provedor. Quem administra vê quais consultas foram feitas, nunca a conversa.",
    `A conversa fica guardada, com os anexos e os dados consultados, ${retention()}. Só você a lê, e pode apagá-la quando quiser.`,
    "A resposta é gerada por IA e pode conter erros. Confira antes de usar.",
  ],
});
