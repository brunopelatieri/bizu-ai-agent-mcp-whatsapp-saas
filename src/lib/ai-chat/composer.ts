import type { AiThreadRow } from "@/db/schema/ai";
import type { StreamModelInput } from "@/lib/ai/run";
import type { ResolvedModel } from "@/lib/ai/types";
import type { AiToolSet } from "@/lib/schemas/ai-chat";

/**
 * Ponto de registro do módulo dos agentes. Conversa com `agent_id` tem as instruções, o modelo, as
 * ferramentas e as paradas montadas por ele; todo o resto do turno (guardas, dono, turno único, vaga,
 * gravação) é o mesmo. Sem compositor registrado, a conversa com agente abre só para leitura.
 */
export type TurnPlan = {
  resolved: ResolvedModel;
  instructions: string;
  tools?: StreamModelInput["tools"];
  stopWhen?: StreamModelInput["stopWhen"];
  /** As áreas com ferramenta neste turno: é por elas que a tela aberta vira pista. */
  areas?: AiToolSet[];
  /** O que autorizou este plano ainda vale? Sem ela, a conferência comum (`stillAllowed`). */
  stillAllowed?: () => Promise<boolean>;
};

export type ComposerInput = {
  tenantId: string;
  userId: string;
  agentId: string;
  /** `null` no pedido que cria a conversa. */
  thread: AiThreadRow | null;
};

export type TurnComposer = (input: ComposerInput) => Promise<TurnPlan>;

let registered: TurnComposer | null = null;

/** Devolve a função que desfaz o registro (testes). */
export function registerTurnComposer(composer: TurnComposer) {
  registered = composer;
  return () => {
    if (registered === composer) registered = null;
  };
}

export const turnComposer = () => registered;
