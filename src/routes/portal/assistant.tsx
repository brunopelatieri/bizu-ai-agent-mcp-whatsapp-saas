import type { MetaFunction } from "react-router";
import { ASSISTANT_NAME } from "@/components/ai-chat";
import { PortalAssistantPage } from "@/pages/portal/assistant-page";

export const meta: MetaFunction = () => [
  { title: `${ASSISTANT_NAME} — Portal do cliente — Bizu SaaS` },
  { name: "robots", content: "noindex" },
];

/** `/portal/assistente` e `/portal/assistente/:threadId`: client-only, sem loader. */
export default function Route() {
  return <PortalAssistantPage />;
}
