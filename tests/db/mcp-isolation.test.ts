import type postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { setEmailProviderForTests } from "@/lib/email/send";
import { createMemoryProvider } from "@/lib/email/providers/memory";
import { TOOLS } from "@/lib/tools/catalog";
import { seedCloudChannel, tenantScope } from "./channels-helpers";
import { seedConversation, seedMessage } from "./inbox-helpers";
import {
  assistantWorld,
  CLAUDE,
  connect,
  enableAssistants,
  fakeTransport,
  mcp,
  rpc,
  type World,
} from "./mcp-helpers";
import { uniquePhone } from "./phone-helpers";
import { addMember, call, cleanUp, connectOwner } from "./tenant-helpers";

/**
 * Duas organizações e um assistente ligado a uma delas: nada da outra sai, por lista nem por id. E o
 * interruptor de dados pessoais, relido a cada pedido.
 */

/** Marca tudo o que é da organização B: não pode aparecer em resposta nenhuma dada à A. */
const FOREIGN = "Zeta-Alheia";

type Org = World & {
  customerId: string;
  tagId: string;
  channelId: string;
  conversationId: string;
  token: string;
};

let owner: postgres.Sql;
let a: Org;
let b: Org;

async function post<T>(path: string, cookie: string, body: unknown) {
  const response = await call("POST", path, { cookie, body });
  expect(response.status, await response.clone().text()).toBeLessThan(300);
  return (await response.json()) as T;
}

const ceiling = (personalData = true) => ({
  sets: personalData ? ["clientes", "atendimento", "organizacao"] : ["organizacao"],
  personalData,
});

async function organization(name: string, label: string): Promise<Org> {
  const world = await assistantWorld(owner, name);
  await enableAssistants(owner, world.tenant.id, ceiling());
  const { cookie } = world.person;
  const { tag } = await post<{ tag: { id: string } }>("/api/tags", cookie, {
    name: `${label}-etiqueta`,
    color: "#000000",
  });
  const { customer } = await post<{ customer: { id: string } }>("/api/customers", cookie, {
    name: `${label}-cliente`,
    phone: uniquePhone(),
    notes: `${label}-observacao`,
    tagIds: [tag.id],
  });
  const scope = tenantScope(world.tenant.id);
  const channelId = (await seedCloudChannel(scope, { name: `${label}-numero` })).id;
  const conversation = await seedConversation(scope, channelId, { waName: `${label}-perfil` });
  await seedMessage(scope, { conversationId: conversation.id, channelId }, { text: `${label}-mensagem` });
  const { tokens } = await connect(CLAUDE, cookie, {
    tenantId: world.tenant.id,
    sets: ["clientes", "atendimento", "organizacao"],
  });
  return {
    ...world,
    customerId: customer.id,
    tagId: tag.id,
    channelId,
    conversationId: conversation.id,
    token: tokens.access_token,
  };
}

beforeAll(async () => {
  setEmailProviderForTests(createMemoryProvider());
  owner = connectOwner();
  await fakeTransport();
  a = await organization("Clínica Isolada A", "Alfa");
  b = await organization(`Clínica ${FOREIGN} B`, FOREIGN);
  // A pessoa da A também é da B: a conexão é de uma organização só.
  await addMember(owner, b.tenant.id, a.person, "admin");
});

afterAll(async () => {
  setEmailProviderForTests(undefined);
  await cleanUp(owner);
  await owner.end();
});

type CallResult = { isError?: boolean; content: { text: string }[] };

async function callTool(token: string, name: string, args: unknown = {}) {
  const response = await mcp(token, {
    jsonrpc: "2.0",
    id: 3,
    method: "tools/call",
    params: { name, arguments: args },
  });
  expect(response.status, await response.clone().text()).toBe(200);
  const result = await rpc<CallResult | undefined>(response);
  // Ferramenta fora da lista é erro do protocolo, sem `result`.
  if (!result) return { unknown: true as const, isError: true, text: "" };
  return { unknown: false as const, isError: result.isError ?? false, text: result.content[0]?.text ?? "" };
}

const listed = async (token: string) =>
  (await rpc<{ tools: { name: string }[] }>(await mcp(token))).tools.map(({ name }) => name);

/**
 * As ferramentas com campo de id (36 caracteres), inclusive em lista. A busca na base de conhecimento
 * fica fora: o `base_id` de outra organização é coberto em `knowledge-isolation.test.ts`. As da plataforma
 * também: leem todas as organizações, e o que cada conexão alcança é de `mcp-platform.test.ts`.
 */
const takesId = () =>
  TOOLS.filter(
    ({ scope, set, jsonSchema }) =>
      scope === "tenant" &&
      set !== "conhecimento" && JSON.stringify(jsonSchema).includes('"minLength":36'),
  ).map(({ name }) => name);

/** O pedido de cada ferramenta com id, apontando para a outra organização. */
const CROSSED: Record<string, { args: () => Record<string, unknown>; expected: RegExp }> = {
  buscar_clientes: { args: () => ({ etiquetas: [b.tagId] }), expected: /"total":0/ },
  ler_cliente: { args: () => ({ id: b.customerId }), expected: /"codigo":"nao_encontrado"/ },
  listar_conversas: { args: () => ({ numero_id: b.channelId }), expected: /"itens":\[\]/ },
  ler_conversa: { args: () => ({ id: b.conversationId }), expected: /"codigo":"nao_encontrado"/ },
  ler_mensagens: { args: () => ({ id: b.conversationId }), expected: /"codigo":"nao_encontrado"/ },
  listar_conversas_do_contato: {
    args: () => ({ id: b.conversationId }),
    expected: /"codigo":"nao_encontrado"/,
  },
};

describe("isolamento entre organizações", () => {
  it("toda ferramenta que recebe id está neste teste", () => {
    expect(takesId().sort()).toEqual(Object.keys(CROSSED).sort());
  });

  it.each(Object.keys(CROSSED))("%s: o id da outra organização não é achado", async (name) => {
    const { args, expected } = CROSSED[name] as (typeof CROSSED)[string];
    const result = await callTool(a.token, name, args());
    expect(result.text).toMatch(expected);
    expect(result.text).not.toContain(FOREIGN);
  });

  it("as próprias respondem: a recusa acima é do isolamento, não de um pedido errado", async () => {
    const card = await callTool(a.token, "ler_cliente", { id: a.customerId });
    expect(card.isError, card.text).toBe(false);
    expect(card.text).toContain("Alfa-observacao");
    expect((await callTool(a.token, "buscar_clientes", { etiquetas: [a.tagId] })).text).toContain(
      "Alfa-cliente",
    );
    const messages = await callTool(a.token, "ler_mensagens", { id: a.conversationId });
    expect(messages.text).toContain("Alfa-mensagem");
    expect((await callTool(a.token, "listar_conversas", { numero_id: a.channelId })).text).toContain(
      "Alfa-perfil",
    );
  });

  it("nenhuma ferramenta sem id traz algo da outra organização", async () => {
    const names = (await listed(a.token)).filter((name) => !takesId().includes(name));
    expect(names).toEqual(
      expect.arrayContaining(["ler_organizacao", "ler_assinatura", "listar_faturas", "listar_auditoria"]),
    );
    for (const name of [...names, "buscar_clientes", "listar_conversas"]) {
      const result = await callTool(a.token, name);
      expect(result.isError, `${name}: ${result.text}`).toBe(false);
      for (const value of [FOREIGN, b.tenant.id, b.customerId, b.tagId, b.channelId, b.conversationId]) {
        expect(result.text, name).not.toContain(value);
      }
    }
  });

  it("a auditoria é a da própria organização", async () => {
    // A resposta não traz id nenhum: o que prova o isolamento é o total ser o da própria organização.
    const linesOf = (tenantId: string) =>
      owner.begin(async (tx) => {
        await tx`select set_config('app.bypass_tenant', 'on', true)`;
        const [row] = await tx`
          select count(*)::int as total from audit_log
          where tenant_id = ${tenantId} and action like 'customer.%'
        `;
        return row?.total as number;
      });
    const mine = await linesOf(a.tenant.id);
    expect(mine).toBeGreaterThan(0);
    expect(await linesOf(b.tenant.id)).toBeGreaterThan(0);

    const { text } = await callTool(a.token, "listar_auditoria", { acao: "customer." });
    expect(JSON.parse(text).total).toBe(mine);
  });
});

describe("interruptor de dados pessoais", () => {
  const CUSTOMER_TOOLS = [
    "buscar_clientes",
    "ler_cliente",
    "listar_conversas",
    "ler_conversa",
    "ler_mensagens",
    "listar_conversas_do_contato",
  ];

  it("desligado, clientes e atendimento somem no pedido seguinte; ligado de novo, voltam", async () => {
    expect(await listed(a.token)).toEqual(expect.arrayContaining(CUSTOMER_TOOLS));

    await enableAssistants(owner, a.tenant.id, { sets: ["clientes", "atendimento", "organizacao"], personalData: false });
    const without = await listed(a.token);
    for (const name of CUSTOMER_TOOLS) expect(without).not.toContain(name);
    // `organizacao` não depende do interruptor.
    expect(without).toContain("ler_organizacao");
    const refused = await callTool(a.token, "ler_cliente", { id: a.customerId });
    // Não está registrada: o protocolo recusa o nome, sem rodar nada.
    expect(refused.unknown).toBe(true);

    await enableAssistants(owner, a.tenant.id, ceiling());
    expect(await listed(a.token)).toEqual(expect.arrayContaining(CUSTOMER_TOOLS));
  });

  it("área tirada do teto também some, com o interruptor ligado", async () => {
    await enableAssistants(owner, a.tenant.id, { sets: ["clientes"], personalData: true });
    expect(await listed(a.token)).not.toContain("ler_organizacao");
    await enableAssistants(owner, a.tenant.id, ceiling());
  });

  it("conexão que não marcou a área não a vê, com tudo liberado na organização", async () => {
    const { tokens } = await connect(CLAUDE, b.person.cookie, { tenantId: b.tenant.id, sets: [] });
    const names = await listed(tokens.access_token);
    for (const name of [...CUSTOMER_TOOLS, "ler_organizacao"]) expect(names).not.toContain(name);
  });
});
