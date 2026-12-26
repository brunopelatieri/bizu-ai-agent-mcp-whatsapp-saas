import { useState } from "react";
import { useAgentOptions, useAgentVersions } from "@/components/agents/agents-api";
import { DEFAULT_CONFIG, type LaneConfig, LaneFields, useLaneRequest } from "@/components/agents/lane-config";
import { PromptPreviewButton } from "@/components/agents/prompt-preview";
import { historyOf, trimHistory } from "@/components/agents/run-stream";
import { TestTurn } from "@/components/agents/test-turn";
import { useTestLane } from "@/components/agents/use-test-lane";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { AGENT_RUN_LIMITS } from "@/lib/agents/limits";
import type { AgentDetail } from "@/lib/schemas/agent";
import { useAuth } from "@/providers/auth-provider";

/** Como está a gravação do rascunho na tela: o teste usa sempre o que está salvo. */
export type DraftSaveState = "saved" | "saving" | "unsaved";

/** Por que não dá para testar. Quem decide é a API; isto só explica o botão desabilitado. */
function useTestBlock() {
  const { user, billing } = useAuth();

  if (user?.impersonatedBy) return "O suporte vê os agentes, mas não roda testes.";
  if (billing?.state === "read_only") {
    return "A organização está em somente leitura: não dá para rodar testes.";
  }

  return null;
}

export function Playground({
  agent,
  saveState,
  compare,
  onCompare,
}: {
  agent: AgentDetail;
  saveState: DraftSaveState;
  compare: boolean;
  onCompare: (value: boolean) => void;
}) {
  const options = useAgentOptions(agent.id, true);
  const versions = useAgentVersions(agent.id).data?.versions ?? [];
  const [input, setInput] = useState("");
  const [first, setFirst] = useState<LaneConfig>(DEFAULT_CONFIG);
  const [second, setSecond] = useState<LaneConfig>(DEFAULT_CONFIG);
  const laneA = useTestLane(agent.id);
  const laneB = useTestLane(agent.id);
  const requestA = useLaneRequest(agent, first, options.data);
  const requestB = useLaneRequest(agent, second, options.data);
  const blocked = useTestBlock();

  const columns = [
    { name: "Configuração A", config: first, set: setFirst, lane: laneA, ...requestA },
    ...(compare
      ? [{ name: "Configuração B", config: second, set: setSecond, lane: laneB, ...requestB }]
      : []),
  ];
  const running = laneA.running || laneB.running;
  const usesDraft = columns.some((column) => column.config.version === "draft");
  const waiting = usesDraft && saveState === "saving";
  const canSend = !blocked && !running && !waiting && Boolean(input.trim());

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!canSend) return;

    const text = input.trim();
    setInput("");
    const started = await Promise.all(columns.map((column) => column.lane.send(text, column.request)));
    // Nada começou: o pedido volta para o campo.
    if (!started.some(Boolean)) setInput((current) => current || text);
  }

  function toggleCompare() {
    if (compare) {
      laneB.stop();
      laneB.clear();
    } else {
      setSecond(first);
    }
    onCompare(!compare);
  }

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="text-base">Teste</CardTitle>
        <Button type="button" variant="outline" size="sm" aria-pressed={compare} disabled={running} onClick={toggleCompare}>
          {compare ? "Fechar o lado a lado" : "Comparar lado a lado"}
        </Button>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <p className="text-muted-foreground">
          Este teste usa as suas permissões e só simula: nada é alterado de verdade.
        </p>

        <div className={compare ? "grid items-start gap-4 md:grid-cols-2" : "grid gap-4"}>
          {columns.map((column) => {
            const history = historyOf(column.lane.turns);
            const trimmed = trimHistory(history).length < history.length;

            return (
              <section key={column.name} aria-label={compare ? column.name : "Configuração do teste"} className="min-w-0 space-y-3">
                {compare ? <h3 className="font-medium">{column.name}</h3> : null}
                <LaneFields
                  config={column.config}
                  onChange={column.set}
                  agent={agent}
                  versions={versions}
                  options={options.data}
                  reasoning={column.reasoning}
                  disabled={column.lane.running}
                />
                <PromptPreviewButton
                  agentId={agent.id}
                  request={column.request}
                  disabled={Boolean(blocked) || (column.config.version === "draft" && saveState === "saving")}
                />
                {column.lane.turns.map((turn) => (
                  <TestTurn key={turn.key} turn={turn} />
                ))}
                {trimmed ? (
                  <p className="text-xs text-muted-foreground">
                    A conversa ficou longa: as mensagens mais antigas não vão ao modelo.
                  </p>
                ) : null}
              </section>
            );
          })}
        </div>

        <form onSubmit={submit} className="space-y-2">
          <Label htmlFor="test-input">Pedido</Label>
          <Textarea
            id="test-input"
            className="min-h-24"
            value={input}
            maxLength={AGENT_RUN_LIMITS.input}
            disabled={Boolean(blocked)}
            onChange={(event) => setInput(event.target.value)}
          />
          {blocked ? <p className="text-muted-foreground">{blocked}</p> : null}
          {waiting ? (
            <p role="status" className="text-muted-foreground">
              Salvando o rascunho. O teste usa o que está salvo.
            </p>
          ) : null}
          {usesDraft && saveState === "unsaved" ? (
            <p className="text-destructive">
              O rascunho tem alterações que não foram salvas: o teste usa a última versão salva.
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={!canSend}>
              Testar
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={!running}
              onClick={() => {
                laneA.stop();
                laneB.stop();
              }}
            >
              Parar
            </Button>
            <Button
              type="button"
              variant="ghost"
              disabled={running || (laneA.turns.length === 0 && laneB.turns.length === 0)}
              onClick={() => {
                laneA.clear();
                laneB.clear();
              }}
            >
              Limpar conversa
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}
