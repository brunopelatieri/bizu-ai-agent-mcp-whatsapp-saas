import { defineTool } from "@/lib/tools/define-tool";
import { toolError } from "@/lib/tools/errors";
import { freeText, idField, pageField } from "@/lib/tools/fields";
import { ok, pageOf, thirdParty } from "@/lib/tools/outcome";

/**
 * A base de conhecimento, só consulta (`docs/specs/agentes/spec-conhecimento.md`, "A ferramenta").
 * Nasce desligado em toda conexão. Quais bases cada um alcança é a **rota** que decide, pelo principal:
 * o `base_id` do modelo só escolhe entre as permitidas.
 *
 * Os tipos da resposta são daqui: o módulo `knowledge` pode ser apagado e o catálogo segue de pé.
 */

const BASES = { method: "GET", path: "/api/knowledge/bases" } as const;
const SEARCH = { method: "GET", path: "/api/knowledge/search" } as const;

type Match = {
  content: string;
  relevance: number;
  page?: number;
  base: { id: string; name: string };
  document: { id: string; title: string };
};
type Found = { matches: Match[]; skippedBases: { id: string; name: string }[] };

export const listarBasesDeConhecimento = defineTool({
  name: "listar_bases_de_conhecimento",
  set: "conhecimento",
  category: "read",
  permission: "knowledge:read",
  title: "Listar bases de conhecimento",
  description:
    "Lista as bases de conhecimento da organização que dá para consultar: id, nome e descrição, para escolher onde buscar. Não altera nada.",
  input: { pagina: pageField() },
  routes: { bases: BASES },
  async execute(ctx, args) {
    const response = await ctx.call("bases");
    if (!response.ok) return response.failure;
    return ok(
      pageOf(response.data, "bases", args.pagina, ({ id, name, description }) => ({
        id,
        nome: name,
        descricao: description,
      })),
    );
  },
});

export const buscarNaBaseDeConhecimento = defineTool({
  name: "buscar_na_base_de_conhecimento",
  set: "conhecimento",
  category: "read",
  permission: "knowledge:read",
  // Serve também quando quem conversa é um cliente: a rota limita as bases e os documentos.
  external: true,
  title: "Buscar na base de conhecimento",
  description:
    "Busca por sentido os trechos das bases de conhecimento que respondem à pergunta. Ao responder à equipe com um trecho, cite o número dele, como [1]. Falha de busca não significa que não há nada. Não altera nada.",
  input: {
    consulta: freeText("Pergunta ou assunto a procurar", 500),
    base_id: idField(
      "Id vindo de listar_bases_de_conhecimento. Omita para buscar em todas as permitidas.",
    ).optional(),
  },
  routes: { busca: SEARCH },
  async execute(ctx, args) {
    const { run } = ctx.principal;
    // A rota limita pela audiência da execução. Acesso externo sem execução externa leria base interna.
    if (ctx.access.audience === "external" && run?.audience !== "external") {
      return toolError("sem_permissao");
    }
    const external = run !== undefined && run.audience !== "internal";

    const response = await ctx.call("busca", {
      query: { q: args.consulta, baseIds: args.base_id },
    });
    if (!response.ok) return response.failure;

    const { matches, skippedBases } = response.data as Found;
    // Formato inesperado é falha, nunca "nada encontrado".
    if (!Array.isArray(matches) || !Array.isArray(skippedBases)) {
      throw new Error("A busca não devolveu a lista de trechos");
    }

    // Quem conversa de fora não recebe nome de base, título de documento nem as bases que ficaram de fora.
    if (external) {
      return ok({
        ...thirdParty({
          trechos: matches.map(({ content }, index) => ({ numero: index + 1, texto: content })),
        }),
        ...(skippedBases.length > 0 && { busca_parcial: true }),
      });
    }

    return ok({
      ...thirdParty({
        trechos: matches.map(({ content, relevance, page, base, document }, index) => ({
          numero: index + 1,
          texto: content,
          relevancia: relevance,
          fonte: {
            documento_id: document.id,
            documento: document.title,
            base_id: base.id,
            base: base.name,
            ...(page !== undefined && { pagina: page }),
          },
        })),
        ...(skippedBases.length > 0 && {
          bases_nao_lidas: skippedBases.map(({ id, name }) => ({ id, nome: name })),
        }),
      }),
      ...(matches.length > 0 && { como_citar: "Cite o número do trecho usado, como [1]." }),
    });
  },
});

export const CONHECIMENTO = [listarBasesDeConhecimento, buscarNaBaseDeConhecimento];
