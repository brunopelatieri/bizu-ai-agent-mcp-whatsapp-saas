import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { PortalChatArea, useChatArea } from "@/components/ai-chat/area";

vi.mock("@/providers/auth-provider", () => ({
  useAuth: () => ({ tenant: { id: "org" }, user: { id: "equipe" } }),
}));

const Key = () => useChatArea().key;
const keyOf = (personId: string) =>
  renderToStaticMarkup(
    <PortalChatArea personId={personId} tenantId="org">
      <Key />
    </PortalChatArea>,
  );

describe("chave do cache do assistente", () => {
  it("no portal, separa um cliente do outro e da equipe da mesma organização", () => {
    const keys = [keyOf("ana"), keyOf("bia"), renderToStaticMarkup(<Key />)];
    expect(new Set(keys).size).toBe(3);
  });
});
