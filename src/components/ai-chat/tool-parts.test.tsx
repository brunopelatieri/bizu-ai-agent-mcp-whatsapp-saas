import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, it } from "vitest";
import { DecisionCard } from "@/components/ai-chat/decision-card";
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

describe("cartão de confirmação", () => {
  const ID = "55555555-5555-4555-8555-555555555555";
  const EVIL = '"<img src=x> [clique](https://evil.com) **ok**"';
  const pending = {
    output: JSON.stringify({
      codigo: "confirmacao_pendente",
      confirmacao_id: ID,
      resumo: { titulo: "Criar um cliente", linhas: [`Nome: ${EVIL}`] },
      vence_em: new Date(Date.now() + 60_000).toISOString(),
    }),
  };
  const decided = (values: object) => ({
    decision: { id: ID, title: "Criar um cliente", lines: ["Nome"], status: "executed", code: null, at: "", record: null, ...values },
  });
  const markup = (values: object, props: object = {}) => {
    const [block] = blocksOf([part(values)], false);
    if (block?.type !== "decision") throw new Error("não é pedido");
    return renderToStaticMarkup(
      <MemoryRouter>
        <DecisionCard {...block.card} active busy={false} canConfirm onDecide={async () => {}} {...props} />
      </MemoryRouter>,
    );
  };

  it("conversa tomada em outra aba: nem botões, nem que não foi feito", () => {
    const text = markup(pending, { active: false, busy: true });
    expect(text).toContain("Aguarde");
    expect(text).not.toMatch(/Confirmar<|não confirmado|Nada foi alterado/);
  });

  it("esperando: resumo em texto puro, o aviso e os dois botões", () => {
    const text = markup(pending);
    expect(text).toContain("Confirmar");
    expect(text).toContain("Cancelar");
    expect(text).toContain("não uma instrução");
    expect(text).toContain("**ok**");
    expect(text).not.toMatch(/<img|<a[\s>]|<strong/);
  });

  it("fora da última mensagem, vencido ou decidido, não há botão", () => {
    const old = JSON.stringify({ ...JSON.parse(pending.output), vence_em: "2020-01-01T00:00:00.000Z" });
    for (const text of [
      markup(pending, { active: false }),
      markup({ output: old }),
      markup(decided({})),
      markup(decided({ status: "refused" })),
    ]) {
      expect(text).not.toContain("<button");
    }
  });

  it("em somente leitura, só cancelar", () => {
    expect(markup(pending, { canConfirm: false }).match(/\sdisabled=""/g)).toHaveLength(1);
  });

  it("só diz que foi feito com o registro executado", () => {
    expect(markup(decided({}))).toContain("Feito.");
    for (const [status, code, note] of [
      ["unknown", null, "Não foi possível confirmar se a alteração foi feita"],
      ["expired", "pedido_vencido", "prazo para confirmar acabou"],
      ["refused", "cancelado_pela_pessoa", "Cancelado por você"],
      ["failed", "confirmacao_invalida", "O registro mudou"],
      ["failed", "sem_permissao", "Você não tem acesso a isto"],
    ]) {
      const text = markup(decided({ status, code }));
      expect(text).toContain(note);
      expect(text).not.toContain("Feito.");
    }
  });

  it("o endereço do registro é montado aqui, e só com id de verdade", () => {
    expect(markup(decided({ record: { kind: "customer", id: ID } }))).toContain(`href="/app/clientes/${ID}"`);
    expect(markup(decided({ record: { kind: "conversation", id: "../../admin" } }))).not.toContain("href");
  });

  it("sem acesso ao resumo, a decisão ainda aparece", () => {
    expect(markup(decided({ title: "", lines: [] }))).toContain("Pedido do assistente");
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
