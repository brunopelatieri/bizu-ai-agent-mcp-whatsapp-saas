import { Hono } from "hono";
import type { McpModule } from "@/api/mcp";
import { activityRoutes } from "@/lib/mcp/activity-routes";
import { appRoutes } from "@/lib/mcp/app-routes";
import { approvalRoutes } from "@/lib/mcp/approval-routes";
import { managementRoutes } from "@/lib/mcp/management-routes";
import { publicRoutes } from "@/lib/mcp/public-routes";

/**
 * Assistentes de terceiros pelo MCP (`docs/context/tech/31-mcp.md`). Módulo opcional: o núcleo descobre
 * as rotas por `src/api/mcp.ts` e o provedor OAuth por `src/lib/auth/mcp-module.ts`, e apagar esta pasta
 * o remove. As tabelas, a revogação e a LGPD delas ficam no núcleo.
 */
const sessionRoutes = new Hono()
  .route("/", appRoutes as unknown as Hono)
  .route("/", managementRoutes as unknown as Hono)
  .route("/", activityRoutes as unknown as Hono)
  .route("/", approvalRoutes as unknown as Hono);

const module: McpModule = { publicRoutes, appRoutes: sessionRoutes };

export default module;
