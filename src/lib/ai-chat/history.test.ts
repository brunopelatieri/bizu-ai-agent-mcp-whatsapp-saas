import { describe, expect, it } from "vitest";
import { buildHistory, type StoredMessage } from "@/lib/ai-chat/history";
import { HISTORY_MAX_MESSAGES } from "@/lib/ai-chat/limits";
import { toModelMessages } from "@/lib/ai/ui-stream";

const message = (
  role: "user" | "assistant",
  text: string,
  values: Partial<StoredMessage> = {},
): StoredMessage => ({ role, text, parts: [{ type: "text", text }], status: "complete", ...values });

const tool = (values: object = {}) => ({
  type: "tool-listar_clientes",
  toolCallId: "c1",
  state: "output-available",
  input: { q: "ana" },
  output: { nomes: ["Ana"] },
  ...values,
});

const big = { contextTokens: 200_000, tools: ["listar_clientes"] };
const texts = (rows: StoredMessage[], options: Parameters<typeof buildHistory>[1] = big) =>
  buildHistory(rows, options).map(({ parts }) => (parts[0] as { text: string }).text);

describe("histórico do modelo", () => {
  it("mantém a ordem e ignora a resposta aberta deste turno e a que falhou sem dizer nada", () => {
    expect(
      texts([
        message("user", "um"),
        message("assistant", "", { parts: [], status: "error" }),
        message("user", "dois"),
        message("assistant", "", { parts: [], status: "streaming" }),
      ]),
    ).toEqual(["um", "dois"]);
  });

  it("corta de trás para a frente, por mensagens, e começa por uma pergunta", () => {
    const rows = Array.from({ length: 101 }, (_, index) =>
      message(index % 2 === 0 ? "user" : "assistant", `m${index}`),
    );
    const kept = texts(rows);

    expect(kept.length).toBeLessThanOrEqual(HISTORY_MAX_MESSAGES);
    expect(kept.at(-1)).toBe("m100");
    expect(buildHistory(rows, big)[0]?.role).toBe("user");
  });

  it("corta por tamanho, na janela do modelo, e nunca o último turno", () => {
    const long = "palavra ".repeat(2_000);
    const rows = [
      message("user", `antiga ${long}`),
      message("assistant", `resposta ${long}`),
      message("user", `atual ${long}`),
    ];

    const kept = texts(rows, { contextTokens: 1_000 });
    expect(kept).toHaveLength(1);
    expect(kept[0]).toMatch(/^atual/);
    expect(texts(rows)).toHaveLength(3);
  });

  it("teto fixo mesmo em modelo de janela enorme", () => {
    const rows = Array.from({ length: 30 }, (_, index) =>
      message(index % 2 === 0 ? "user" : "assistant", "x".repeat(20_000)),
    );

    expect(texts([...rows, message("user", "agora")], { contextTokens: 2_000_000 }).length).toBeLessThan(15);
  });

  it("resultado de ferramenta: inteiro nos dois últimos turnos, marcador nos anteriores", () => {
    const answer = message("assistant", "achei", { parts: [tool(), { type: "text", text: "achei" }] });
    const rows = [
      message("user", "1"), answer,
      message("user", "2"), answer,
      message("user", "3"),
    ];
    const outputs = buildHistory(rows, big)
      .flatMap(({ parts }) => parts as Array<{ type: string; output?: unknown }>)
      .filter(({ type }) => type.startsWith("tool-"))
      .map(({ output }) => output);

    expect(outputs).toEqual([
      expect.objectContaining({ resultado_omitido: true }),
      { nomes: ["Ana"] },
    ]);
  });

  it("ferramenta que a pessoa perdeu: nem o resultado do turno anterior volta ao modelo", () => {
    const rows = [
      message("user", "1"),
      message("assistant", "achei", { parts: [tool(), { type: "text", text: "achei" }] }),
      message("user", "2"),
    ];
    for (const tools of [["listar_equipe"], [], undefined]) {
      const sent = JSON.stringify(buildHistory(rows, { contextTokens: 200_000, tools }));
      expect(sent).not.toContain("Ana");
      expect(sent).toContain("não tem mais acesso");
    }
  });

  it("do atendimento, só o resultado lido na pergunta atual: a conversa pode ter mudado de atendente", () => {
    const answer = message("assistant", "achei", { parts: [tool(), { type: "text", text: "achei" }] });
    const options = { ...big, mayChange: ["listar_clientes"] };
    const before = JSON.stringify(buildHistory([message("user", "1"), answer, message("user", "2")], options));
    expect(before).not.toContain("Ana");
    expect(before).toContain("pode ter mudado");
    // Na continuação depois de um clique, a pergunta atual ainda é a mesma.
    expect(JSON.stringify(buildHistory([message("user", "1"), answer], options))).toContain("Ana");
  });

  describe("pedido decidido", () => {
    const decision = { id: "d1", title: "Criar", lines: ["NOME"], status: "executed", code: null, at: "", record: null };
    const decided = (status = "executed", output: unknown = '{"cliente":"Ana"}') =>
      message("assistant", "", { parts: [tool({ output, decision: { ...decision, status } })] });
    const sent = (rows: StoredMessage[], options = {}) => JSON.stringify(buildHistory(rows, { ...big, ...options }));

    it("no turno em que foi decidido, o modelo lê o desfecho, e nunca o cartão", async () => {
      const history = buildHistory([message("user", "1"), decided()], big);
      const converted = JSON.stringify(await toModelMessages(history));
      expect(converted).toContain("Ana");
      expect(converted).not.toContain("NOME");
    });

    it.each([
      ["executed", "sim"],
      ["unknown", "não se sabe"],
      ["refused", "não"],
    ])("%s, depois: diz se foi feito, sem convidar a repetir", (status, feito) => {
      const old = [message("user", "1"), decided(status), message("user", "2"), message("user", "3")];
      const lost = [message("user", "1"), decided(status), message("user", "2")];
      for (const text of [sent(old), sent(lost, { tools: [] })]) {
        expect(text).toContain(`"alteracao_feita":"${feito}"`);
        expect(text).not.toContain("de novo se precisar");
        expect(text).not.toContain("Ana");
      }
    });

    it("sem a ferramenta, nem os argumentos voltam ao provedor", () => {
      const part = { ...tool(), input: { documento: "CPF-123" } };
      const rows = [message("user", "1"), message("assistant", "", { parts: [part] }), message("user", "2")];
      expect(sent(rows)).toContain("CPF-123");
      expect(sent(rows, { tools: [] })).not.toContain("CPF-123");
    });

    it("a resposta que falhou depois da decisão fica no histórico", () => {
      const failed = { ...decided(), status: "error" as const };
      expect(sent([message("user", "1"), failed, message("user", "2")])).toContain("Ana");
    });
  });

  it("chamada sem desfecho recebe um de erro, e o provedor aceita a conversa", async () => {
    const rows = [
      message("user", "1"),
      message("assistant", "", {
        status: "stopped",
        parts: [tool({ state: "input-available", output: undefined })],
      }),
      message("user", "2"),
    ];
    const converted = await toModelMessages(buildHistory(rows, big));
    const results = converted.filter(({ role }) => role === "tool");

    expect(results).toHaveLength(1);
    expect(JSON.stringify(results)).toContain("interrompida");
  });

  it("modelo que não chama ferramentas não recebe as chamadas antigas", () => {
    const rows = [
      message("user", "1"),
      message("assistant", "", { parts: [{ type: "step-start" }, tool()] }),
      message("user", "2"),
      message("assistant", "achei", { parts: [tool(), { type: "text", text: "achei" }] }),
      message("user", "3"),
    ];

    expect(texts(rows, { ...big, capabilities: [] } as typeof big)).toEqual(["1", "2", "achei", "3"]);
  });

  it("raciocínio e metadados do provedor nunca voltam ao modelo", () => {
    const history = buildHistory(
      [
        message("user", "1"),
        message("assistant", "ok", {
          parts: [
            { type: "reasoning", text: "SEGREDO" },
            { type: "text", text: "ok", providerMetadata: { x: { reasoning: "SEGREDO" } } },
            { type: "file", url: "https://exemplo.com" },
          ],
        }),
      ],
      big,
    );

    expect(JSON.stringify(history)).not.toContain("SEGREDO");
    expect(history[1]?.parts).toEqual([{ type: "text", text: "ok" }]);
  });
});
