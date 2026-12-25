import type { MetaFunction } from "react-router";
import { AuthorizeAssistantPage } from "@/pages/authorize-assistant-page";

export const meta: MetaFunction = () => [
  { title: "Autorizar assistente — Bizu SaaS" },
  { name: "robots", content: "noindex" },
];

export default AuthorizeAssistantPage;
