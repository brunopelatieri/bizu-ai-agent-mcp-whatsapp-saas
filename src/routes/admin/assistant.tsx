import type { MetaFunction } from "react-router";
import { AiAssistantPage, ASSISTANT_NAME } from "@/components/ai-chat";

export const meta: MetaFunction = () => [
  { title: `${ASSISTANT_NAME} — Administração — Bizu SaaS` },
  { name: "robots", content: "noindex" },
];

/** `/admin/assistente` e `/admin/assistente/:threadId`: client-only, sem loader. */
export default function Route() {
  return <AiAssistantPage />;
}
