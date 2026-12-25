import { Hono } from "hono";
import type { AiChatModule } from "@/api/ai-chat";
import { chatRoutes } from "@/lib/ai-chat/routes/app";
import { keysRoutes } from "@/lib/ai-chat/routes/keys";
import { settingsRoutes } from "@/lib/ai-chat/routes/settings";
import { chatIsOn } from "@/lib/ai-chat/settings-store";

/**
 * O assistente de chat (`docs/context/tech/34-assistente-chat.md`). Módulo opcional: o núcleo o descobre
 * por `src/api/ai-chat.ts`, e apagar esta pasta o remove. As tabelas e a LGPD delas ficam no núcleo.
 */
const appRoutes = new Hono();
appRoutes.route("/", settingsRoutes);
appRoutes.route("/", chatRoutes);
appRoutes.route("/", keysRoutes);

const module: AiChatModule = {
  appRoutes,
  async meInfo({ tenantId, permissions, impersonating }) {
    return {
      enabled: !impersonating && permissions.includes("ai_chat:use") && (await chatIsOn(tenantId)),
      manage: permissions.includes("ai_chat:manage"),
    };
  },
};

export default module;
