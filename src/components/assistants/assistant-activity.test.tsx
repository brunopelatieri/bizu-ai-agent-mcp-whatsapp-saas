import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AssistantActivityTable } from "@/components/assistants/assistant-activity";
import type { AssistantActivityItem } from "@/lib/schemas/assistants";

const item: AssistantActivityItem = {
  id: "1",
  tool: "listar_equipe",
  title: "Listar equipe",
  category: "read",
  outcome: "refused",
  createdAt: "2026-12-25T12:00:00.000Z",
  connectionId: "c",
  app: "Claude",
  person: "Ana",
};

describe("tabela da atividade", () => {
  it("diz a ferramenta, o tipo, o resultado e quem, em palavras de gente", () => {
    const html = renderToStaticMarkup(<AssistantActivityTable items={[item]} />);
    for (const text of ["Listar equipe", "Consulta", "Recusada", "Claude · Ana"]) {
      expect(html).toContain(text);
    }
  });

  it("conexão que já saiu e pessoa removida não quebram a linha", () => {
    const gone = { ...item, app: null, person: null };
    const html = renderToStaticMarkup(<AssistantActivityTable items={[gone]} />);
    expect(html).toContain("Conexão removida");
    expect(html).not.toContain("null");
  });

  it("sem chamadas, diz isso", () => {
    expect(renderToStaticMarkup(<AssistantActivityTable items={[]} />)).toContain("Nenhuma chamada");
  });
});
