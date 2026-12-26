import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ApprovalItem } from "@/components/assistants/approvals";
import type { AssistantApproval } from "@/lib/schemas/assistants";

const approval: AssistantApproval = {
  id: "1",
  appName: "Claude",
  action: "Excluir o cliente",
  requestedAt: "2026-12-26T12:00:00.000Z",
  expiresAt: "2026-12-26T12:15:00.000Z",
  record: { kind: "ready", label: "Ana Souza", details: ["Telefone: (11) 98888-7777"], impact: ["Ela sai da organização.", "2 conversas somem."] },
};
const html = (changes: Partial<AssistantApproval> = {}, pending = false) =>
  renderToStaticMarkup(
    <ApprovalItem approval={{ ...approval, ...changes }} pending={pending} onDecide={() => {}} />,
  );

describe("um pedido de exclusão", () => {
  it("mostra quem pediu, o registro e o impacto antes dos botões", () => {
    const text = html();
    for (const part of ["Pedido por Claude", "Excluir o cliente “Ana Souza”", "Telefone: (11) 98888-7777", "2 conversas somem."]) {
      expect(text).toContain(part);
      expect(text.indexOf(part)).toBeLessThan(text.indexOf("<button"));
    }
    expect(text.match(/<button/g)).toHaveLength(2);
  });

  it.each([
    ["changed", "mudou"],
    ["missing", "não existe mais"],
    ["unreadable", "Não foi possível ler"],
  ] as const)("%s: explica e só deixa recusar", (kind, reason) => {
    const text = html({ record: { kind } });
    expect(text).toContain(reason);
    expect(text.match(/<button/g)).toHaveLength(1);
    expect(text).toContain("Recusar");
  });

  it("enquanto um é decidido, os dois botões esperam", () => {
    expect(html({}, true).match(/<button[^>]* disabled=""/g)).toHaveLength(2);
  });
});
