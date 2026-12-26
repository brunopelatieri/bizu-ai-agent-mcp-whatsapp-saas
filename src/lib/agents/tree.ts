import type { AgentErrorCode } from "@/lib/agents/errors";

/**
 * O que é comum à árvore de uma execução (A10): o sinal de parada, o prazo e o dinheiro. Na AG2 a árvore
 * tem só a raiz; o sub-agente (AG4) entra com um nó novo na **mesma** árvore, sem ganhar tempo nem verba.
 */
export type RunTreeNode = { tree: RunTree; runId: string; depth: number };

export class RunTree {
  private readonly controller = new AbortController();
  private readonly deadline: number;
  private readonly spent = new Map<string, bigint>();
  private stopCause: AgentErrorCode | null = null;

  constructor(
    readonly rootRunId: string,
    /** `budgetMicroUsd: null`: quem paga é a chave da organização, e não há teto em dinheiro. */
    readonly limits: { timeoutS: number; budgetMicroUsd: bigint | null },
  ) {
    this.deadline = Date.now() + limits.timeoutS * 1000;
  }

  get signal(): AbortSignal {
    return this.controller.signal;
  }

  /** Por que a árvore parou. A primeira causa vale. */
  get cause(): AgentErrorCode | null {
    return this.stopCause;
  }

  /** Sem motivo no `abort`: ele chegaria a quem lê o stream. */
  stop(cause: AgentErrorCode) {
    this.stopCause ??= cause;
    this.controller.abort();
  }

  /** O total de **uma** execução até aqui: substitui o anterior dela, não soma. */
  report(runId: string, costMicroUsd: bigint | null) {
    this.spent.set(runId, costMicroUsd ?? 0n);
  }

  get spentMicroUsd(): bigint {
    return [...this.spent.values()].reduce((total, cost) => total + cost, 0n);
  }

  /** O que resta para um nó novo ou para o próximo passo. */
  get remainingMicroUsd(): bigint | null {
    const { budgetMicroUsd } = this.limits;
    if (budgetMicroUsd === null) return null;

    const rest = budgetMicroUsd - this.spentMicroUsd;
    return rest > 0n ? rest : 0n;
  }

  get remainingSeconds(): number {
    return Math.max(0, (this.deadline - Date.now()) / 1000);
  }

  /** Dinheiro ou tempo acabou? */
  get exhausted(): AgentErrorCode | null {
    if (this.remainingMicroUsd === 0n) return "AGENT_BUDGET_REACHED";
    if (this.remainingSeconds === 0) return "AGENT_TIMEOUT";

    return null;
  }
}

/** As árvores deste processo. As de outro veem o pedido de parada no banco (`recheck.ts`). */
const running = new Map<string, RunTree>();

export const registerTree = (tree: RunTree) => void running.set(tree.rootRunId, tree);
export const unregisterTree = (tree: RunTree) => void running.delete(tree.rootRunId);

/** Para a árvore inteira, se ela roda aqui. */
export const stopTree = (rootRunId: string) => running.get(rootRunId)?.stop("AGENT_STOPPED");
