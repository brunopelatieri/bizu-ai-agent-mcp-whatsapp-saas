import type { MetaFunction } from "react-router";
import { AiSettingsPanel } from "@/components/ai-chat";
import { SettingsNav } from "@/components/app/settings-nav";

export const meta: MetaFunction = () => [
  { title: "IA — Bizu SaaS" },
  { name: "robots", content: "noindex" },
];

export default function SettingsAi() {
  return (
    <div className="max-w-2xl space-y-6">
      <h1 className="text-2xl font-bold tracking-tight text-foreground">Configurações</h1>
      <SettingsNav />
      <AiSettingsPanel />
    </div>
  );
}
