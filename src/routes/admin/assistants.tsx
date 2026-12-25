import type { MetaFunction } from "react-router";
import { AdminAssistantsPage } from "@/pages/admin/assistants-page";

export const meta: MetaFunction = () => [
  { title: "Assistentes — Administração — Bizu SaaS" },
  { name: "robots", content: "noindex" },
];

export default AdminAssistantsPage;
