import type postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { getAuth } from "@/lib/auth/server";
import { resetEnvForTests } from "@/lib/env";
import { INSTRUCTIONS } from "@/lib/mcp/server";
import {
  asOwner,
  assistantWorld,
  CLAUDE,
  connect,
  enableAssistants,
  fakeTransport,
  mcp,
  memberOf,
  raw,
  rpc,
  type World,
} from "./mcp-helpers";
import { cleanUp, connectOwner } from "./tenant-helpers";

/** O contrato com os aplicativos, em JSON-RPC cru, nas duas formas do protocolo. */

let owner: postgres.Sql;
let world: World;
let token: string;
let connectionId: string;

beforeAll(async () => {
  owner = connectOwner();
  await fakeTransport();
  world = await assistantWorld(owner);
  const connection = await connect(CLAUDE, world.person.cookie, { tenantId: world.tenant.id });
  token = connection.tokens.access_token;
  connectionId = connection.connectionId;
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  resetEnvForTests();
});

afterAll(async () => {
  await cleanUp(owner);
  await owner.end();
});

const NEW = "2026-07-28";
const OLD = "2025-11-25";

type Send = (method: string, params?: Record<string, unknown>, as?: string) => Response | Promise<Response>;

/** Sem sessão: cada pedido se basta. */
const oldForm: Send = (method, params = {}, as = token) =>
  mcp(as, { jsonrpc: "2.0", id: 7, method, params }, { "MCP-Protocol-Version": OLD });

/** O envelope vai em cada pedido, e os cabeçalhos repetem o método e o nome. */
const newForm: Send = (method, params = {}, as = token) =>
  mcp(
    as,
    {
      jsonrpc: "2.0",
      id: 7,
      method,
      params: {
        ...params,
        _meta: {
          "io.modelcontextprotocol/protocolVersion": NEW,
          "io.modelcontextprotocol/clientInfo": { name: "teste", version: "1.0.0" },
          "io.modelcontextprotocol/clientCapabilities": {},
        },
      },
    },
    {
      "MCP-Protocol-Version": NEW,
      "Mcp-Method": method,
      ...(typeof params.name === "string" ? { "Mcp-Name": params.name } : {}),
    },
  );

type CallResult = { isError?: boolean; content: { type: string; text: string }[] };

async function callTool(send: Send, name: string, args: unknown = {}, as?: string) {
  const response = await send("tools/call", { name, arguments: args }, as);
  expect(response.status, await response.clone().text()).toBe(200);
  const result = await rpc<CallResult>(response);
  expect(result.content).toHaveLength(1);
  return { isError: result.isError ?? false, body: JSON.parse(result.content[0]?.text ?? "null") };
}

const NAMES = [
  "contexto_da_conexao",
  "ler_plano_e_uso",
  "listar_equipe",
  "listar_etiquetas",
  "listar_campos_adicionais",
  "listar_numeros_de_whatsapp",
];

describe("abertura", () => {
  it("initialize (2025-11-25): versão, instruções e só ferramentas, sem sessão", async () => {
    const response = await oldForm("initialize", {
      protocolVersion: OLD,
      capabilities: {},
      clientInfo: { name: "teste", version: "1.0.0" },
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("mcp-session-id")).toBeNull();
    const result = await rpc<Record<string, unknown>>(response);
    expect(result).toMatchObject({
      protocolVersion: OLD,
      serverInfo: { name: "bizu" },
      instructions: INSTRUCTIONS,
    });
    expect(Object.keys(result.capabilities as object)).toEqual(["tools"]);
  });

  it("server/discover (2026-07-28): em JSON, com as mesmas instruções", async () => {
    const response = await newForm("server/discover");
    expect(response.status, await response.clone().text()).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    const result = await rpc<Record<string, unknown>>(response);
    expect(result).toMatchObject({ instructions: INSTRUCTIONS });
    expect(result.supportedVersions).toContain(NEW);
  });
});

describe.each<[string, Send]>([
  [OLD, oldForm],
  [NEW, newForm],
])("ferramentas em %s", (_version, send) => {
  it("tools/list: nome, título, schema portátil e anotações", async () => {
    const { tools } = await rpc<{ tools: Record<string, unknown>[] }>(await send("tools/list"));
    expect(tools.map(({ name }) => name)).toEqual(NAMES);
    for (const tool of tools) {
      expect(tool.title).toEqual(expect.any(String));
      expect(tool.inputSchema).toMatchObject({ type: "object", additionalProperties: false });
      expect(tool.outputSchema).toBeUndefined();
      expect(tool.annotations).toEqual({
        title: tool.title,
        readOnlyHint: true,
        destructiveHint: false,
        openWorldHint: false,
      });
    }
  });

  it("tools/call: as seis respondem um texto em JSON", async () => {
    for (const name of NAMES) {
      const { isError, body } = await callTool(send, name);
      expect(isError, name).toBe(false);
      expect(body, name).toEqual(expect.any(Object));
    }
  });

  it("entrada inválida volta com o campo e a dica, em português, e não vira linha", async () => {
    const count = async () =>
      (await asOwner(owner, (tx) => tx`select 1 from tool_call where via_id = ${connectionId}`)).length;
    const before = await count();
    for (const args of [{ pagina: 0 }, { pagina: "x" }, { tenant_id: "outra" }]) {
      const { isError, body } = await callTool(send, "listar_equipe", args);
      expect(isError).toBe(true);
      expect(body).toMatchObject({ codigo: "entrada_invalida", dica: expect.any(String) });
    }
    expect(await count()).toBe(before);
  });

  it("ferramenta que não existe, ou que a pessoa não alcança, é a mesma recusa", async () => {
    const { person } = await memberOf(owner, world.tenant.id, "member");
    // O colaborador do template não vê os números de WhatsApp.
    await asOwner(owner, async (tx) => {
      const [row] = await tx`select role from member where user_id = ${person.id}`;
      expect(row?.role).toBe("member");
    });
    const { tokens } = await connect(CLAUDE, person.cookie, { tenantId: world.tenant.id });
    const { tools } = await rpc<{ tools: { name: string }[] }>(
      await send("tools/list", {}, tokens.access_token),
    );
    const visible = tools.map(({ name }) => name);
    const hidden = NAMES.filter((name) => !visible.includes(name));

    const answerTo = async (name: string) => {
      const response = await send("tools/call", { name, arguments: {} }, tokens.access_token);
      const text = (await response.text()).replaceAll(name, "X");
      return { status: response.status, text };
    };
    const unknown = await answerTo("ferramenta_que_nao_existe");
    expect(unknown.text).toMatch(/error/i);
    for (const name of hidden) expect(await answerTo(name)).toEqual(unknown);
  });

  it("sem recursos, prompts nem assinaturas", async () => {
    for (const method of ["resources/list", "prompts/list"]) {
      expect(await (await send(method)).text(), method).toMatch(/"error"/);
    }
  });
});

describe("transporte", () => {
  it("GET e DELETE: 405 com Allow", async () => {
    for (const method of ["GET", "DELETE"]) {
      const response = await raw(method, "/api/mcp", { headers: { Authorization: `Bearer ${token}` } });
      expect(response.status, method).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }
  });

  it("sem token: 401 que aponta os metadados", async () => {
    const response = await mcp(null);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toMatch(/^Bearer .*resource_metadata=/);
  });

  it("sem as chaves para conferir o token: 503 com Retry-After, nunca 401", async () => {
    // 401 faria o aplicativo jogar fora uma autorização que ainda vale.
    const api = getAuth().api as unknown as { getJwks(): Promise<unknown> };
    const keys = vi.spyOn(api, "getJwks").mockRejectedValue(new Error("banco fora"));
    // As chaves ficam em memória por um minuto: adianta o relógio para lê-las de novo.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 5 * 60_000);
    const response = await mcp(token);
    expect(keys).toHaveBeenCalled();
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("5");
    expect(response.headers.get("www-authenticate")).toBeNull();
  });
});

describe("recusas", () => {
  it("limite por minuto da conexão: resposta de ferramenta com a espera, e fica registrada", async () => {
    vi.stubEnv("MCP_RATE_PER_MIN", "1");
    resetEnvForTests();
    const limited = await assistantWorld(owner);
    const { tokens, connectionId: id } = await connect(CLAUDE, limited.person.cookie, {
      tenantId: limited.tenant.id,
    });
    const as = tokens.access_token;
    expect((await callTool(newForm, "listar_equipe", {}, as)).isError).toBe(false);
    const { isError, body } = await callTool(newForm, "listar_equipe", {}, as);
    expect(isError).toBe(true);
    expect(body).toMatchObject({
      codigo: "limite_de_chamadas",
      tente_em_segundos: expect.any(Number),
    });
    const rows = await asOwner(
      owner,
      (tx) => tx`select outcome, code from tool_call where via_id = ${id} order by created_at`,
    );
    expect([...rows]).toMatchObject([
      { outcome: "ok", code: null },
      { outcome: "refused", code: "limite_de_chamadas" },
    ]);
  });

  it("organização suspensa: a conexão nem abre", async () => {
    const suspended = await assistantWorld(owner);
    const { tokens } = await connect(CLAUDE, suspended.person.cookie, { tenantId: suspended.tenant.id });
    await asOwner(
      owner,
      (tx) => tx`update organization set status = 'suspended' where id = ${suspended.tenant.id}`,
    );
    expect((await newForm("tools/list", {}, tokens.access_token)).status).toBe(401);
  });

  it("com a edição e a exclusão liberadas, entram só as escritas da área marcada; exclusão ainda não existe", async () => {
    const wide = await assistantWorld(owner);
    await enableAssistants(owner, wide.tenant.id, {
      write: true,
      delete: true,
      sets: ["atendimento"],
      personalData: true,
    });
    const { tokens } = await connect(CLAUDE, wide.person.cookie, {
      tenantId: wide.tenant.id,
      writeEnabled: true,
      deleteEnabled: true,
      sets: ["atendimento"],
    });
    const { tools } = await rpc<{ tools: { name: string }[] }>(
      await newForm("tools/list", {}, tokens.access_token),
    );
    expect(tools.map(({ name }) => name)).toEqual([
      ...NAMES,
      "listar_conversas",
      "ler_conversa",
      "ler_mensagens",
      "listar_conversas_do_contato",
      "assumir_conversa",
      "atribuir_conversa",
      "mudar_situacao_da_conversa",
      "favoritar_mensagem",
      "renomear_contato",
      "vincular_contato_a_cliente",
      "salvar_contato_como_cliente",
    ]);
  });
});
