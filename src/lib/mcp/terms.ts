/**
 * Termo de quem conecta um assistente, em texto puro. Mudou o sentido? Suba a versão: a próxima
 * autorização pede o aceite de novo, e a versão aceita fica gravada na conexão. É um ponto de partida:
 * quem publica o produto confirma com o jurídico, principalmente a transferência internacional.
 */
export const MCP_TERMS_VERSION = "2026-12";

export const mcpTerms = {
  version: MCP_TERMS_VERSION,
  title: "Termo de conexão de assistentes",
  paragraphs: [
    "O que o assistente consultar nesta organização é enviado à empresa que o oferece (por exemplo, Anthropic, OpenAI ou xAI), que processa os dados fora do Brasil e segundo os termos dela.",
    "A organização é a controladora dos dados pessoais e decide usar o recurso. Conecte apenas o necessário e só com autorização de quem responde por ela.",
    "O assistente age em seu nome, com as suas permissões e dentro do que a organização liberou. O que ele fizer fica registrado como feito por você.",
    "As respostas são geradas por IA e podem conter erros. Elas não substituem a conferência de uma pessoa.",
    "Você pode desconectar o assistente a qualquer momento. Trocar a senha também desconecta.",
  ],
} as const;
