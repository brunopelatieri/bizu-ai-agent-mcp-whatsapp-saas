import type { MetaFunction } from "react-router";
import { AgentEditorPage } from "@/pages/app/agentes-editor-page";

export const meta: MetaFunction = () => [
  { title: "Agente — Bizu SaaS" },
  { name: "robots", content: "noindex" },
];

export default AgentEditorPage;
