import { describe, expect, it } from "vitest";
import { portalError, portalErrorCode } from "@/lib/ai-chat/portal/errors";
import { AiError } from "@/lib/ai/errors";
import { TenantRuleError } from "@/lib/tenant/errors";

describe("erros do assistente do portal", () => {
  it("o que é da organização com a plataforma vira um código só, sem o motivo", () => {
    for (const code of ["AI_NO_KEY", "AI_KEY_INVALID", "AI_NO_CREDIT", "AI_BUDGET_REACHED", "AI_DISABLED"] as const) {
      const shown = portalError(new AiError(code)) as TenantRuleError;
      expect([shown.status, shown.code]).toEqual([503, "AI_PORTAL_UNAVAILABLE"]);
      expect(shown.message).toBe("O assistente não está disponível agora.");
      expect(portalErrorCode(code)).toBe("AI_PORTAL_UNAVAILABLE");
    }
  });

  it("o resto passa como veio", () => {
    const limit = new TenantRuleError(429, "AI_PORTAL_DAILY_LIMIT", "Volte amanhã.");
    expect(portalError(limit)).toBe(limit);
    const other = new Error("x");
    expect(portalError(other)).toBe(other);
    expect([portalErrorCode(null), portalErrorCode("AI_ERROR")]).toEqual([null, "AI_ERROR"]);
  });
});
