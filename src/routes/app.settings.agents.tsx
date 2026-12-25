import type { MetaFunction } from "react-router";
import { AgentsSettingsPage } from "@/pages/app/agentes-settings-page";

export const meta: MetaFunction = () => [
  { title: "Configurações de agentes — Bizu SaaS" },
  { name: "robots", content: "noindex" },
];

export default AgentsSettingsPage;
