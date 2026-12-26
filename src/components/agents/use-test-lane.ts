import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useAgentsKey } from "@/components/agents/agents-api";
import {
  applyEvent,
  historyOf,
  newTurn,
  streamPlayground,
  trimHistory,
  type Turn,
} from "@/components/agents/run-stream";
import { apiFetch } from "@/lib/api/client";
import type { AgentRunOverrides, PlaygroundPreviewInput } from "@/lib/schemas/agent-runs";

export type LaneRequest = Pick<PlaygroundPreviewInput, "version" | "overrides">;

type Current = { controller: AbortController; runId: string | null; stopRequested: boolean };

const stopRun = (runId: string) =>
  apiFetch(`/api/agents/runs/${runId}/stop`, { method: "POST" }).catch((error: Error) => {
    toast.error(error.message);
  });

/** Uma coluna de teste: a conversa dela (só no estado do navegador) e a execução em curso. */
export function useTestLane(agentId: string) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [running, setRunning] = useState(false);
  const current = useRef<Current | null>(null);
  const counter = useRef(0);
  const queryClient = useQueryClient();
  const agentsKey = useAgentsKey();

  // Sair da tela só larga a leitura: a execução segue e aparece em Execuções.
  useEffect(() => () => current.current?.controller.abort(), []);

  /** `false`: nem começou (a recusa fica no turno). */
  async function send(input: string, request: { version: LaneRequest["version"]; overrides?: AgentRunOverrides }) {
    if (current.current) return false;

    const run: Current = { controller: new AbortController(), runId: null, stopRequested: false };
    current.current = run;
    counter.current += 1;
    const key = counter.current;
    const history = trimHistory(historyOf(turns));
    const update = (change: (turn: Turn) => Turn) =>
      setTurns((list) => list.map((turn) => (turn.key === key ? change(turn) : turn)));

    setTurns((list) => [...list, newTurn(key, input)]);
    setRunning(true);
    try {
      await streamPlayground(
        agentId,
        { ...request, input, history },
        (event) => {
          if (event.type === "start") {
            run.runId = event.runId;
            // Pediram para parar antes de a execução ter nome.
            if (run.stopRequested) void stopRun(event.runId);
          }
          update((turn) => applyEvent(turn, event));
        },
        run.controller.signal,
      );
    } catch (error) {
      if (!run.controller.signal.aborted) {
        update((turn) => ({ ...turn, calling: [], error: (error as Error).message }));
      }
    } finally {
      current.current = null;
      setRunning(false);
      void queryClient.invalidateQueries({ queryKey: [...agentsKey, "runs"] });
    }

    return run.runId !== null;
  }

  function stop() {
    const run = current.current;
    if (!run || run.stopRequested) return;

    run.stopRequested = true;
    if (run.runId) void stopRun(run.runId);
  }

  return { turns, running, send, stop, clear: () => setTurns([]) };
}
