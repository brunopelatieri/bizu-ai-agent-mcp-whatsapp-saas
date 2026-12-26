import { afterEach, describe, expect, it, vi } from "vitest";
import { withScreen } from "@/lib/ai-chat/screen-context";
import { allowedSets, availableSets } from "@/lib/ai-chat/sets";
import type { AiSettingRow } from "@/lib/ai-chat/settings-store";
import { accessOf, areasOf } from "@/lib/ai-chat/tools";
import type { HistoryMessage } from "@/lib/ai/ui-stream";
import { allPermissions } from "@/lib/auth/permissions";
import { TOOLS } from "@/lib/tools/catalog";
import { selectTools } from "@/lib/tools/registry";

const setting = (values: Partial<AiSettingRow> = {}) =>
  ({ sets: ["basico"], personalDataEnabled: false, ...values }) as AiSettingRow;

const server = vi.hoisted(() => ({ KNOWLEDGE_ENABLED: true }));
vi.mock("@/lib/env", () => ({ getEnv: () => server }));

const knowledge = (on: boolean) => {
  server.KNOWLEDGE_ENABLED = on;
};

afterEach(() => knowledge(true));

const names = (values: Partial<AiSettingRow>, permissions: readonly string[] = allPermissions) =>
  selectTools(
    TOOLS,
    accessOf({ role: "owner", tenantName: "", permissions, setting: setting(values) }),
  ).map(({ name }) => name);

const everySet = ["basico", "clientes", "atendimento", "organizacao", "conhecimento", "plataforma"];

describe("o que o assistente alcança", () => {
  it("sem nada ligado, só a área básica", () => {
    expect(names({})).toContain("ler_plano_e_uso");
    expect(names({})).not.toContain("buscar_clientes");
    expect(names({ sets: [] })).toEqual(names({}));
  });

  it("área com dado pessoal só com o interruptor", () => {
    knowledge(true);
    expect(allowedSets(setting({ sets: everySet }))).toEqual(["organizacao"]);
    expect(names({ sets: everySet })).not.toContain("buscar_clientes");
    expect(names({ sets: everySet, personalDataEnabled: true })).toContain("buscar_clientes");
  });

  it("nunca ferramenta da plataforma nem de escrita, digam o que disserem a organização e o banco", () => {
    const access = accessOf({
      role: "owner",
      tenantName: "",
      permissions: allPermissions,
      setting: setting({
        sets: everySet,
        personalDataEnabled: true,
        writeEnabled: true,
        deleteEnabled: true,
      }),
    });

    expect(access.sets).not.toContain("plataforma");
    expect(access.locks).toEqual({ write: false, configure: false, delete: false });
    for (const tool of selectTools(TOOLS, access)) {
      expect([tool.scope, tool.category], tool.name).toEqual(["tenant", "read"]);
    }
  });

  it("módulo desligado no servidor: a área não existe", () => {
    knowledge(false);
    expect(availableSets()).not.toContain("conhecimento");
    expect(allowedSets(setting({ sets: everySet, personalDataEnabled: true }))).not.toContain(
      "conhecimento",
    );
    knowledge(true);
    expect(availableSets()).toContain("conhecimento");
  });

  it("a pessoa sem a permissão não vê a área nem a ferramenta", () => {
    const on = setting({ sets: ["clientes", "organizacao"], personalDataEnabled: true });

    // `ler_organizacao` é de toda a equipe; as outras da área pedem permissão própria.
    expect(areasOf(on, [])).toEqual(["organizacao"]);
    expect(areasOf(on, ["customer:read"])).toEqual(["clientes", "organizacao"]);
    expect(names(on, ["customer:read"])).not.toContain("ler_assinatura");
  });
});

describe("contexto de tela", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const messages: HistoryMessage[] = [
    { role: "user", parts: [{ type: "text", text: "um" }] },
    { role: "assistant", parts: [{ type: "text", text: "dois" }] },
    { role: "user", parts: [{ type: "text", text: "três" }] },
  ];

  it("entra só na última pergunta, com o id e a frase do servidor", () => {
    const result = withScreen(messages, { kind: "customer", id }, ["clientes"]);

    expect(result.slice(0, 2)).toEqual(messages.slice(0, 2));
    expect(result[2]?.parts).toHaveLength(2);
    expect(JSON.stringify(result[2]?.parts[1])).toContain(`na tela de um cliente, id ${id}`);
    expect(messages[2]?.parts).toHaveLength(1);
  });

  it("sem a área no turno, ou sem tela, nada muda", () => {
    expect(withScreen(messages, { kind: "customer", id }, ["organizacao"])).toBe(messages);
    expect(withScreen(messages, undefined, ["clientes"])).toBe(messages);
    expect(withScreen(messages, { kind: "customer", id })).toBe(messages);
  });
});
