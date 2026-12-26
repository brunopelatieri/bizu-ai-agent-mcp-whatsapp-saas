import { statusLabel } from "@/lib/tools/catalog/clientes";
import { defineTool } from "@/lib/tools/define-tool";
import { maskDocument, ok } from "@/lib/tools/outcome";

/**
 * O conjunto do assistente do portal: o cliente consulta só o próprio cadastro, na organização da
 * conversa. A rota não recebe id, e a ficha sai sempre de quem pergunta. Projeção à mão: o documento
 * inteiro não vai ao provedor nem fica gravado na conversa. Rota nova entra em `PORTAL_READABLE`.
 */

const FICHA = { method: "GET", path: "/api/portal/customer" } as const;

type Card = {
  tenant: { name: string };
  customer: {
    name: string;
    email: string | null;
    phone: string | null;
    document: string | null;
    status: string;
  };
};

export const contextoDoPortal = defineTool({
  name: "contexto_do_portal",
  set: "portal",
  scope: "portal",
  category: "read",
  permission: null,
  title: "Contexto do portal",
  description:
    "Chame primeiro. Diz a organização, o nome e a situação da pessoa que está conversando e o que este assistente pode fazer por ela.",
  input: {},
  routes: { ficha: FICHA },
  async execute(ctx) {
    const response = await ctx.call("ficha");
    if (!response.ok) return response.failure;
    const { tenant, customer } = response.data as Card;

    return ok({
      organizacao: tenant.name,
      pessoa: customer.name,
      situacao: statusLabel(customer.status),
      pode: ["conversar", "consultar o próprio cadastro"],
      nao_pode: [
        "alterar dados",
        "falar com a equipe",
        "ver pedidos, pagamentos ou conversas",
        "ver outros clientes",
      ],
    });
  },
});

export const lerMeuCadastro = defineTool({
  name: "ler_meu_cadastro",
  set: "portal",
  scope: "portal",
  category: "read",
  permission: null,
  title: "Ler meu cadastro",
  description:
    "Lê o cadastro da pessoa que está conversando, nesta organização: nome, e-mail, telefone, situação e documento mascarado. Não lê o de mais ninguém e não altera nada.",
  input: {},
  routes: { ficha: FICHA },
  async execute(ctx) {
    const response = await ctx.call("ficha");
    if (!response.ok) return response.failure;
    const { customer } = response.data as Card;

    return ok({
      nome: customer.name,
      email: customer.email,
      telefone: customer.phone,
      situacao: statusLabel(customer.status),
      documento: maskDocument(customer.document),
    });
  },
});

export const PORTAL = [contextoDoPortal, lerMeuCadastro];
