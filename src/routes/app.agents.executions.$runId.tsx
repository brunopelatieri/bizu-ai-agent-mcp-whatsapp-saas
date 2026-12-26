import type { MetaFunction } from "react-router";
import { AgentRunPage } from "@/pages/app/agentes-execucao-page";

export const meta: MetaFunction = () => [
  { title: "Execução — Bizu SaaS" },
  { name: "robots", content: "noindex" },
];

export default AgentRunPage;
