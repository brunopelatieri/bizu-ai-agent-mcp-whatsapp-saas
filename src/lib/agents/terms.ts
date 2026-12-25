/**
 * Termo de uso dos agentes, que o proprietário aceita ao ligar o módulo. É um **modelo** (PA14): o
 * template não afirma adequação jurídica; o texto final e a revisão por advogado são de quem
 * controla os dados. Mudou o texto, mude a versão: quem aceitou a anterior aceita de novo ao ligar.
 */

export const AGENT_TERMS_VERSION = "2026-12";

export const AGENT_TERMS = {
  version: AGENT_TERMS_VERSION,
  title: "Termo de uso dos agentes (modelo)",
  paragraphs: [
    "Os agentes enviam ao provedor de inteligência artificial as instruções escritas pela organização, o que a pessoa pede e o que as ferramentas permitidas devolvem, o que pode incluir dados pessoais de clientes quando você ligar esse interruptor. O que já foi enviado fica sob a política de retenção do provedor e não pode ser apagado por aqui.",
    "Um agente age com as permissões da pessoa que o usa ou que o armou, nunca com mais, e dentro do que você liberar nesta tela.",
    "Cada execução é registrada. O conteúdo dela fica guardado por um prazo curto (padrão de 30 dias) e é lido por quem executou e pelo proprietário da organização.",
    "O conteúdo produzido por um agente pode estar errado. Quem usa confere antes de agir.",
  ],
} as const;
