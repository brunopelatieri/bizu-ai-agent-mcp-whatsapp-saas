import type { MetaFunction } from "react-router";
import { KnowledgePage } from "@/pages/knowledge-page";

export const meta: MetaFunction = () => [
  { title: "Base de conhecimento — Bizu SaaS" },
  { name: "robots", content: "noindex" },
];

export default function Route() {
  return <KnowledgePage />;
}
