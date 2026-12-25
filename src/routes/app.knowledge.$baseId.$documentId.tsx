import type { MetaFunction } from "react-router";
import { KnowledgeDocumentPage } from "@/pages/knowledge-document-page";

export const meta: MetaFunction = () => [
  { title: "Documento — Bizu SaaS" },
  { name: "robots", content: "noindex" },
];

export default function Route() {
  return <KnowledgeDocumentPage />;
}
