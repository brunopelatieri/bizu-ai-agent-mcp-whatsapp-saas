import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { screenOf } from "@/components/ai-chat/screen-context";
import { Sources } from "@/components/ai-chat/thread-view";
import { blocksOf, sourcesOf } from "@/components/ai-chat/tool-parts";
import { ToolCard } from "@/components/ai/tool-card";

const part = (values: object = {}) => ({
  type: "tool-buscar_clientes",
  toolCallId: "c1",
  title: "Buscar clientes",
  state: "output-available",
  input: { busca: "ana", etiquetas: ["a", "b"], situacao: "ativo" },
  output: JSON.stringify({ itens: [{ nome: "SEGREDO" }] }),
  ...values,
});

const card = (values: object = {}, answering = false) => {
  const [block] = blocksOf([part(values)], answering);
  if (block?.type !== "tool") throw new Error("não é ferramenta");
  return block.card;
};
const html = (values: object = {}, answering = false) =>
  renderToStaticMarkup(<ToolCard {...card(values, answering)} />);

describe("cartões de ferramenta", () => {
  it("concluída: o que foi pedido, nunca o resultado", () => {
    expect(card()).toMatchObject({
      state: "done",
      title: "Consulta: Buscar clientes",
      details: [
        { label: "Busca", value: "ana" },
        { label: "Etiquetas", value: "a, b" },
        { label: "Situação", value: "ativo" },
      ],
    });
    expect(html()).not.toContain("SEGREDO");
  });

  it("chamando enquanto responde; interrompida depois disso", () => {
    expect(card({ state: "input-available" }, true).state).toBe("running");
    expect(card({ state: "input-streaming", input: undefined }, true).state).toBe("running");
    expect(card({ state: "input-available" })).toMatchObject({
      state: "failed",
      note: "A consulta foi interrompida.",
    });
  });

  it("recusa mostra o texto do código, nunca o que o servidor escreveu para o modelo", () => {
    const output = JSON.stringify({ codigo: "sem_permissao", mensagem: "PARA O MODELO", dica: "X" });
    expect(card({ output })).toMatchObject({ state: "failed" });
    expect(html({ output })).toContain("Você não tem acesso a isto");
    expect(html({ output })).not.toContain("PARA O MODELO");

    const unknown = JSON.stringify({ codigo: "codigo_novo", mensagem: "m" });
    expect(card({ output: unknown }).note).toBe("Não foi possível concluir esta consulta.");
  });

  it("argumento do modelo é texto puro: sem HTML, link nem imagem", () => {
    const markup = html({
      input: { busca: '<img src=x onerror="a()"> ![x](https://evil.com/p.png)', filtro: { a: 1 } },
    });

    expect(markup).not.toMatch(/<img|<a[\s>]/);
    expect(markup).toContain("&lt;img");
  });

  it("nome inventado pelo modelo não aparece", () => {
    const markup = html({ type: "dynamic-tool", toolName: "apagar_tudo", title: undefined, state: "output-error" });
    expect(markup).not.toContain("apagar_tudo");
  });

  it("texto e ferramentas ficam na ordem, sem bloco vazio", () => {
    const blocks = blocksOf(
      [{ type: "step-start" }, { type: "text", text: "Vou ver." }, part(), { type: "text", text: " " }],
      false,
    );
    expect(blocks.map(({ type }) => type)).toEqual(["text", "tool"]);
  });
});

describe("fontes", () => {
  const base = "11111111-1111-4111-8111-111111111111";
  const doc = "22222222-2222-4222-8222-222222222222";
  const excerpt = (numero: number, fonte: object = {}) => ({
    numero,
    texto: "trecho",
    fonte: { documento_id: doc, documento: "Manual", base_id: base, base: "Casa", ...fonte },
  });
  const search = (...trechos: object[]) =>
    part({ output: JSON.stringify({ third_party_content: { trechos } }) });

  it("um documento só aparece uma vez, com os números e as páginas", () => {
    expect(sourcesOf([search(excerpt(1, { pagina: 3 }), excerpt(2, { pagina: 3 }))])).toEqual([
      { href: `/app/conhecimento/${base}/${doc}`, title: "Manual", numbers: [1, 2], pages: [3] },
    ]);
  });

  it("com duas buscas, o número não diz de qual delas é", () => {
    expect(sourcesOf([search(excerpt(1)), search(excerpt(1))])[0]?.numbers).toEqual([]);
  });

  it("id que não é id, texto do modelo, recusa e resultado cortado não viram fonte", () => {
    const cut = part({ output: '{"third_party_content":{"trechos":[ … [resultado cortado]' });
    const spoken = { type: "text", text: JSON.stringify({ third_party_content: { trechos: [excerpt(1)] } }) };
    expect(sourcesOf([search(excerpt(1, { base_id: "../../admin" })), cut, spoken, part()])).toEqual([]);
  });

  it("o nome do documento é texto puro, e o link é interno", () => {
    const markup = renderToStaticMarkup(
      <MemoryRouter>
        <Sources sources={sourcesOf([search(excerpt(1, { documento: "<img src=x>" }))])} />
      </MemoryRouter>,
    );
    expect(markup).toContain(`href="/app/conhecimento/${base}/${doc}"`);
    expect(markup).not.toContain("<img");
  });
});

describe("tela aberta", () => {
  const id = "11111111-1111-4111-8111-111111111111";

  it("só registro da lista, com id de verdade", () => {
    expect(screenOf(`/app/clientes/${id}`)).toEqual({ kind: "customer", id });
    expect(screenOf(`/app/atendimento/${id}`)).toEqual({ kind: "conversation", id });
    expect(screenOf(`/app/conhecimento/${id}/${id}`)).toEqual({ kind: "knowledge_base", id });
    for (const path of ["/app/clientes", "/app/clientes/importar", `/app/equipe/${id}`, `/admin/tenants/${id}`]) {
      expect(screenOf(path), path).toBeUndefined();
    }
  });
});
