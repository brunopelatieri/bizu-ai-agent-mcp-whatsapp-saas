import { assertAbsoluteUrl, formatDate } from "@/lib/email/templates/format";
import { renderLayout } from "@/lib/email/templates/layout";

export type AssistantConnectedInput = {
  name: string;
  /** Declarado pelo aplicativo: o host é que foi conferido. */
  appName: string;
  appHost: string;
  organizationName: string;
  connectedAt: Date;
  url: string;
};

export const previewInput: AssistantConnectedInput = {
  name: "Ana",
  appName: "Claude",
  appHost: "claude.ai",
  organizationName: "Clínica Teste",
  connectedAt: new Date("2026-12-08T12:00:00Z"),
  url: "http://localhost:5173/app/configuracoes/assistentes",
};

/** O nome vem do aplicativo: uma linha só e curta, para não virar um recado dentro do e-mail. */
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim().slice(0, 60);

export function assistantConnectedTemplate(input: AssistantConnectedInput) {
  return renderLayout({
    subject: "Um assistente foi conectado à sua conta",
    heading: `Olá, ${input.name}`,
    paragraphs: [
      `O aplicativo ${oneLine(input.appName)} (${input.appHost}) passou a agir em seu nome na organização ${input.organizationName}, em ${formatDate(input.connectedAt)}.`,
      "Você pode ver e revogar as suas conexões quando quiser.",
    ],
    action: { label: "Minhas conexões", url: assertAbsoluteUrl(input.url) },
    // A lista mostra só a organização aberta: o aviso diz qual abrir.
    footnote: `Não foi você? Troque a sua senha, que encerra todas as conexões, ou abra a organização ${input.organizationName} e revogue esta.`,
  });
}
