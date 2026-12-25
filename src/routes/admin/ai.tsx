import type { MetaFunction } from "react-router";
import { AdminAiPage } from "@/pages/admin/ai/ai-page";

export const meta: MetaFunction = () => [
  { title: "IA — Administração — Bizu SaaS" },
  { name: "robots", content: "noindex" },
];

export default function Route() {
  return <AdminAiPage />;
}
