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
import { WRITE_ARGS, type WriteTarget, writeTarget } from "./tool-write-helpers";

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
  /** O que as ferramentas de escrita mudariam. */
  target: WriteTarget;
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
  write: true, delete: true,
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
    writeEnabled: true, deleteEnabled: true,
  });
  return {
    ...world,
    customerId: customer.id,
    tagId: tag.id,
    channelId,
    conversationId: conversation.id,
    token: tokens.access_token,
    target: await writeTarget(scope, world.tenant.id, channelId, label),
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
}, 60_000);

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
  criar_cliente: {
    args: () => ({ nome: "x", telefone: uniquePhone(), etiquetas: [b.tagId] }),
    expected: /"codigo":"(nao_encontrado|entrada_invalida)"/,
  },
  ...Object.fromEntries(
    Object.entries(WRITE_ARGS)
      .filter(([name]) => name !== "criar_cliente")
      .map(([name, args]) => [
        name,
        { args: () => args(b.target, b.person.id), expected: /"codigo":"nao_encontrado"/ },
      ]),
  ),
};

/** Tudo o que uma escrita poderia mudar na organização. */
const snapshotOf = (tenantId: string) =>
  owner.begin(async (tx) => {
    await tx`select set_config('app.bypass_tenant', 'on', true)`;
    return [
      ...(await tx`select id::text, name, notes, status, updated_at::text from customer where tenant_id = ${tenantId} order by id`),
      ...(await tx`select customer_id::text, tag_id::text from customer_tag where tenant_id = ${tenantId} order by 1, 2`),
      ...(await tx`select id::text, status, assigned_user_id::text, updated_at::text from conversation where tenant_id = ${tenantId} order by id`),
      ...(await tx`select id::text, name, customer_id::text, user_id::text from chat_contact where tenant_id = ${tenantId} order by id`),
      ...(await tx`select id::text, name from tag where tenant_id = ${tenantId} order by id`),
      ...(await tx`select id::text, key from custom_field where tenant_id = ${tenantId} order by id`),
      ...(await tx`select id::text, status from tool_approval where tenant_id = ${tenantId} order by id`),
      ...(await tx`select id::text, is_favorite from message where tenant_id = ${tenantId} order by id`),
    ];
  });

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

  it("id próprio misturado com id alheio: recusa, e nada muda na outra organização", async () => {
    const before = await snapshotOf(b.tenant.id);
    const mine = a.target;
    const mixed: [string, Record<string, unknown>][] = [
      ["aplicar_etiqueta_no_cliente", { cliente_id: mine.customerId, etiqueta_id: b.target.tagId }],
      ["aplicar_etiqueta_no_cliente", { cliente_id: b.target.customerId, etiqueta_id: mine.tagId }],
      ["atribuir_conversa", { id: mine.conversationId, atendente_id: b.person.id }],
      ["vincular_contato_a_cliente", { conversa_id: mine.conversationId, cliente_id: b.target.customerId }],
      [
        "salvar_contato_como_cliente",
        { conversa_id: mine.strangerConversationId, nome: "x", etiquetas: [b.target.tagId] },
      ],
    ];
    for (const [name, args] of mixed) {
      const result = await callTool(a.token, name, args);
      expect(result.isError, `${name}: ${result.text}`).toBe(true);
      expect(result.text).toMatch(/"codigo":"(nao_encontrado|entrada_invalida)"/);
      expect(result.text).not.toContain(FOREIGN);
    }
    for (const name of Object.keys(CROSSED)) {
      await callTool(a.token, name, (CROSSED[name] as (typeof CROSSED)[string]).args());
    }
    expect(await snapshotOf(b.tenant.id)).toEqual(before);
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
