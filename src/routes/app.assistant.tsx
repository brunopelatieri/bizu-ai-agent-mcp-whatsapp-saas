import type { MetaFunction } from "react-router";
import { AiAssistantPage, ASSISTANT_NAME } from "@/components/ai-chat";

export const meta: MetaFunction = () => [
  { title: `${ASSISTANT_NAME} — Bizu SaaS` },
  { name: "robots", content: "noindex" },
];

/** `/app/assistente` e `/app/assistente/:threadId`: client-only, sem loader. */
export default function Route() {
  return <AiAssistantPage />;
}
