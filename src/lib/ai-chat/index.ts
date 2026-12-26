import { Hono } from "hono";
import type { AiChatModule } from "@/api/ai-chat";
import { adminChatIsOn, mayUseAdminChat, readAdminChat } from "@/lib/ai-chat/platform/setting-store";
import { adminChatRoutes } from "@/lib/ai-chat/routes/admin";
import { chatRoutes } from "@/lib/ai-chat/routes/app";
import { keysRoutes } from "@/lib/ai-chat/routes/keys";
import { portalChatRoutes } from "@/lib/ai-chat/routes/portal";
import { settingsRoutes } from "@/lib/ai-chat/routes/settings";
import { chatIsOn, portalSetting } from "@/lib/ai-chat/settings-store";

/**
 * O assistente de chat (`docs/context/tech/34-assistente-chat.md`). Módulo opcional: o núcleo o descobre
 * por `src/api/ai-chat.ts`, e apagar esta pasta o remove. As tabelas e a LGPD delas ficam no núcleo.
 */
const appRoutes = new Hono();
appRoutes.route("/", settingsRoutes);
appRoutes.route("/", chatRoutes);
appRoutes.route("/", keysRoutes);
appRoutes.route("/", adminChatRoutes);

const module: AiChatModule = {
  appRoutes,
  portalRoutes: new Hono().route("/", portalChatRoutes),
  portalInfo: async (tenantId) => ({ enabled: (await portalSetting(tenantId)) !== null }),
  async meInfo({ tenantId, permissions, impersonating }) {
    return {
      enabled: !impersonating && permissions.includes("ai_chat:use") && (await chatIsOn(tenantId)),
      manage: permissions.includes("ai_chat:manage"),
    };
  },
  async adminInfo(person) {
    const manage = person.platformRole === "platform_owner" && person.impersonatedBy === null;
    return {
      enabled: mayUseAdminChat(person) && adminChatIsOn(await readAdminChat()),
      manage,
    };
  },
};

export default module;
