import type { MetaFunction } from "react-router";
import { AgentRunsPage } from "@/pages/app/agentes-execucoes-page";

export const meta: MetaFunction = () => [
  { title: "Execuções — Bizu SaaS" },
  { name: "robots", content: "noindex" },
];

export default AgentRunsPage;
