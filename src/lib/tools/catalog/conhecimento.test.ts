import { describe, expect, it } from "vitest";
import { buscarNaBaseDeConhecimento, listarBasesDeConhecimento } from "@/lib/tools/catalog/conhecimento";
import { textForModel } from "@/lib/tools/outcome";
import { runForTest } from "@/lib/tools/testing";

/** O que as ferramentas da base de conhecimento deixam sair, com a rota devolvendo mais do que deve. */

const BASE = "44444444-4444-4444-8444-444444444444";
const DOCUMENT = "55555555-5555-4555-8555-555555555555";

const match = {
  content: "Trinta dias de férias.",
  relevance: 0.9,
  page: 2,
  base: { id: BASE, name: "Regras da casa", embeddingModelRef: "alfa:x" },
  document: { id: DOCUMENT, title: "Manual", piiFlags: ["email"] },
};

const run = (
  args: Record<string, unknown>,
  body: unknown,
  options: Omit<NonNullable<Parameters<typeof runForTest>[2]>, "answers"> = {},
) =>
  runForTest(buscarNaBaseDeConhecimento, args, {
    answers: { "GET /api/knowledge/search": { body } },
    ...options,
    access: { permissions: ["knowledge:read"], ...options.access },
  });

describe("listar_bases_de_conhecimento", () => {
  it("devolve id, nome e descrição, e nada mais", async () => {
    const { outcome } = await runForTest(listarBasesDeConhecimento, {}, {
      access: { permissions: ["knowledge:read"] },
      answers: {
        "GET /api/knowledge/bases": {
          body: {
            bases: [{ id: BASE, name: "Regras", description: "Da casa", chunks: 9, createdBy: "u" }],
            limits: { bases: 1 },
          },
        },
      },
    });

    expect(outcome).toEqual({
      kind: "ok",
      data: { itens: [{ id: BASE, nome: "Regras", descricao: "Da casa" }], pagina: 1, total: 1, tem_mais: false },
    });
  });
});

describe("buscar_na_base_de_conhecimento", () => {
  it("manda a pergunta e a base pedida, e projeta por lista branca", async () => {
    const body = { matches: [match], skippedBases: [] };
    const { outcome, calls } = await run({ consulta: "férias", base_id: BASE }, body);

    expect(calls[0]?.query).toEqual({ q: "férias", baseIds: BASE });
    expect(outcome).toMatchObject({
      kind: "ok",
      data: {
        third_party_content: {
          trechos: [
            {
              numero: 1,
              texto: "Trinta dias de férias.",
              relevancia: 0.9,
              fonte: { documento_id: DOCUMENT, documento: "Manual", base_id: BASE, base: "Regras da casa", pagina: 2 },
            },
          ],
        },
        como_citar: expect.stringContaining("[1]"),
      },
    });
    expect(textForModel(outcome)).not.toMatch(/alfa:x|piiFlags|email/);
  });

  it("sem base pedida, não manda o campo", async () => {
    const { calls } = await run({ consulta: "férias" }, { matches: [], skippedBases: [] });

    expect(calls[0]?.query).toEqual({ q: "férias" });
  });

  it("diz à equipe quais bases ficaram de fora, pelo nome", async () => {
    const { outcome } = await run({ consulta: "a" }, { matches: [], skippedBases: [{ id: BASE, name: "Grande" }] });

    expect(outcome).toMatchObject({
      data: { third_party_content: { trechos: [], bases_nao_lidas: [{ id: BASE, nome: "Grande" }] } },
    });
  });

  it("para fora, só número e texto; o corte vira um sim ou não", async () => {
    const { outcome } = await run(
      { consulta: "a" },
      { matches: [match], skippedBases: [{ id: BASE, name: "Grande" }] },
      {
        principal: {
          via: "agent",
          run: { runId: "r", rootRunId: "r", knowledgeBaseIds: [BASE], audience: "external" },
        },
        access: { audience: "external" },
      },
    );

    expect(outcome).toMatchObject({ kind: "ok", data: { busca_parcial: true } });
    const sent = textForModel(outcome);
    expect(sent).toContain("Trinta dias");
    expect(sent).not.toMatch(/Regras da casa|Manual|Grande|fonte|relevancia|como_citar/);
    expect(sent).not.toContain(BASE);
  });

  it.each([{}, { matches: null, skippedBases: [] }, { matches: [] }])(
    "resposta sem as listas é falha, nunca vazio: %j",
    async (body) => {
      const { outcome } = await run({ consulta: "a" }, body);

      expect(outcome).toMatchObject({ kind: "error", code: "erro_interno" });
    },
  );

  it("não aceita lista de bases, organização nem audiência por argumento", async () => {
    for (const extra of [{ baseIds: [BASE] }, { tenant_id: BASE }, { audience: "internal" }, { limit: 12 }]) {
      const { outcome, calls } = await run({ consulta: "a", ...extra }, {});
      expect(outcome).toMatchObject({ code: "entrada_invalida" });
      expect(calls).toHaveLength(0);
    }
  });
});
