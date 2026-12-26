import { readRun, type RunViewer } from "@/lib/agents/run-store";
import type { AgentRunDetail } from "@/lib/schemas/agent-runs";
import type { ExampleBody } from "@/lib/schemas/agent-tuning";
import { notFound, TenantRuleError } from "@/lib/tenant/errors";
import { addExamples } from "./example-store";

/**
 * "Virar exemplo" (`spec-ajuste.md`, "De onde vem um exemplo"). O texto é o que a pessoa editou; a execução
 * diz de onde ele veio e quem pode fazer isso:
 *
 * - teste: quem o rodou;
 * - botão no produto ou gatilho: quem pode ler o conteúdo (a pessoa da execução ou o proprietário);
 * - conversa: ninguém, porque ela é privada da pessoa; avaliação: o texto já está no caso.
 *
 * Para todos os demais a resposta é a mesma de uma execução que não existe.
 */
const canPromote = (run: AgentRunDetail) => {
  if (run.mode === "playground") return run.mine;
  if (run.mode === "action" || run.mode === "trigger") return !run.contentHidden;

  return false;
};

export async function promoteRun(viewer: RunViewer, runId: string, body: ExampleBody) {
  const run = await readRun(viewer, runId);
  if (!canPromote(run)) throw notFound("Execução não encontrada.");
  // Só dentro do prazo do conteúdo: apagado ou podado, não há de onde copiar.
  if (run.input === null) {
    throw new TenantRuleError(
      409,
      "AGENT_RUN_CONTENT_GONE",
      "O conteúdo desta execução já foi apagado.",
    );
  }
  if (!run.agentId) {
    throw new TenantRuleError(409, "AGENT_RUN_NO_AGENT", "O agente desta execução foi excluído.");
  }

  const [id] = await addExamples(
    viewer.tenantId,
    run.agentId,
    [{ ...body, source: run.mode === "playground" ? "playground" : "run", sourceRunId: run.id }],
    viewer,
  );

  return { id, agentId: run.agentId };
}
