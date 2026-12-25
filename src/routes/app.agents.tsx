import type { MetaFunction } from "react-router";
import { AgentsPage } from "@/pages/app/agentes-page";

export const meta: MetaFunction = () => [
  { title: "Agentes — Bizu SaaS" },
  { name: "robots", content: "noindex" },
];

export default AgentsPage;
