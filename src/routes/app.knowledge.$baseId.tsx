import type { MetaFunction } from "react-router";
import { KnowledgeBasePage } from "@/pages/knowledge-base-page";

export const meta: MetaFunction = () => [
  { title: "Base de conhecimento — Bizu SaaS" },
  { name: "robots", content: "noindex" },
];

export default function Route() {
  return <KnowledgeBasePage />;
}
