import type { z } from "zod";
import type { Permission } from "@/lib/auth/permissions";
import type { ToolPrincipal } from "@/lib/auth/principal";
import type { ToolCategory, ToolLock, ToolScope, ToolSet } from "@/lib/tools/sets";

export type { ToolPrincipal } from "@/lib/auth/principal";

/** `token`: código de uso único. `human`: a pessoa aprova na tela, só em `delete`. */
export type Confirmation = "none" | "token" | "human";

export type DeclaredRoute = {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Rota da API, com `:param`. Não existe segmento de organização: o tenant é o do principal. */
  path: `/api/${string}`;
  params?: Record<string, "uuid" | "int">;
};

/** Como uma chamada termina. Quem transforma em resposta de protocolo é o adaptador. */
export type Outcome =
  | { kind: "ok"; data: unknown }
  /** Um portão não deixou: permissão, limite, trava, confirmação, simulação. */
  | { kind: "refused"; code: string; content: Record<string, unknown> }
  /** Não deu certo: entrada, não encontrado, conflito, falha interna. */
  | { kind: "error"; code: string; content: Record<string, unknown> };

export type ApiResult =
  | { ok: true; status: number; data: unknown }
  /** `failure` já está pronta para o modelo: a ferramenta só a devolve. */
  | { ok: false; status: number; failure: Outcome };

export type CallRequest = {
  params?: Record<string, string | number>;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
};

/**
 * O que a origem libera **agora**. Montado pelo adaptador a cada pedido, como a interseção do que a
 * pessoa marcou, do teto da organização, do plano e das permissões dela. Só restringe: quem autoriza
 * de verdade é a rota.
 */
export type ToolAccess = {
  role: string;
  /** Nulo na conexão da plataforma. */
  tenantName: string | null;
  /** As da pessoa agora, de `permissionsOf`. */
  permissions: readonly string[];
  locks: Record<ToolLock, boolean>;
  sets: readonly ToolSet[];
  /** Agentes: se presente, só passa a ferramenta cujo nome está na lista. */
  only?: readonly string[];
  /** Agentes: com `external`, só passa ferramenta `external`. */
  audience?: "internal" | "external";
  /** Agentes: `write` que roda sem clique em gatilho armado. Vale só com `via: "agent"`. */
  autonomous?: readonly string[];
};

/** O resumo que a pessoa lê antes de decidir. Todo valor do produto entra por `quoted()`. */
export type Summary = { title: string; lines: readonly string[] };

export type ToolContext<Route extends string = string> = {
  principal: ToolPrincipal;
  access: ToolAccess;
  /** Só alcança as rotas que a própria ferramenta declarou. Nunca lança por resposta da API. */
  call(route: Route, request?: CallRequest): Promise<ApiResult>;
  /**
   * `null`: confirmado, siga. Senão, devolva o desfecho. `args` são os da chamada, inteiros; `state` é o que
   * a ferramenta leu e mostrou: se mudar até a segunda chamada (ou o clique, no chat), não vale.
   */
  requireConfirmation(
    args: Record<string, unknown>,
    summary: Summary,
    options?: { state?: unknown },
  ): Promise<Outcome | null>;
  /**
   * Só em `delete`: lê o alvo por `approval.target`, abre (ou reencontra) o pedido e devolve
   * `aprovacao_pendente`. Nunca executa.
   */
  requestApproval(id: string): Promise<Outcome>;
  /** Só em ferramenta com `conditionalConfirmation`. */
  skipConfirmation(): void;
};

/** O registro a excluir, como está agora. */
export type ApprovalTarget = {
  /** O nome dele, como veio da rota: quem mostra é que o põe entre aspas. */
  label: string;
  /** O que sai junto, com as palavras do diálogo de exclusão da tela. */
  impact: readonly string[];
  /**
   * Só para a tela, **nunca para o assistente**: o que identifica o registro e nenhuma ferramenta muda. Sem
   * isto, ele renomeia um registro, pede a exclusão, e a pessoa só lê o nome que ele escolheu.
   */
  details?: readonly string[];
  /** O que a pessoa viu ao decidir. Se mudar depois do pedido, ele não vale. */
  state: unknown;
  /** O corpo do `DELETE`, se a rota exige um. */
  body?: unknown;
};

export type ToolInput = Record<string, z.ZodType>;
export type ToolRoutes = Record<string, DeclaredRoute>;

/**
 * O resumo de uma escrita **sem** confirmação declarada, para o cartão do chat, onde toda escrita pede o
 * clique. Só lê, e por rotas próprias: elas não mudam o que a ferramenta exige nem alcança. Um desfecho no
 * lugar do resumo recusa o pedido antes de incomodar a pessoa.
 */
export type ToolPreview<Args> = {
  routes: ToolRoutes;
  describe(ctx: Pick<ToolContext, "call" | "access">, args: Args): Promise<Summary | Outcome>;
};

export type ToolSpec<F extends ToolInput, R extends ToolRoutes> = {
  /** `verbo_recurso`, em pt-BR sem acento. */
  name: string;
  set: ToolSet;
  category: ToolCategory;
  /** Padrão: `tenant`. */
  scope?: ToolScope;
  /** O que a pessoa precisa ter para a ferramenta **aparecer**. `null`: só ser membro. */
  permission: Permission | readonly Permission[] | null;
  /** Padrão: `human` em `delete`, `none` no resto. */
  confirmation?: Confirmation;
  /** Só em `delete`. */
  approval?: {
    /** O que a pessoa lê no pedido, com o verbo: "Excluir o cliente". */
    action: string;
    /** A rota que o clique da **pessoa** executa. O modelo não a alcança. */
    route: DeclaredRoute;
    /** Como ler o alvo. A mesma leitura serve ao pedido, à tela e ao clique. */
    target: {
      type: string;
      /** Um `GET` de `routes`. Com `:id` no caminho, ele recebe o do alvo. */
      route: string;
      query?: CallRequest["query"];
      /** `null`: não está na resposta. */
      read(data: unknown, id: string): ApprovalTarget | null;
    };
  };
  conditionalConfirmation?: true;
  /** Serve também quando quem conversa é um terceiro. Só em `read`. */
  external?: true;
  /** Escrita que só acrescenta. */
  additive?: true;
  /** Só em escrita sem confirmação. Ausente: o cartão mostra o título e os argumentos. */
  preview?: ToolPreview<z.infer<z.ZodObject<F>>>;
  /** Teto próprio por hora e por origem, de 1 a 1000. Nunca em `read`. */
  hourlyLimit?: number;
  title: string;
  /** De 20 a 350 caracteres. */
  description: string;
  /** Todo campo com `.describe()` (`fields.ts` traz os prontos). */
  input: F;
  /** Tudo o que o modelo alcança por esta ferramenta. */
  routes: R;
  execute(
    ctx: ToolContext<keyof R & string>,
    args: z.infer<z.ZodObject<F>>,
  ): Promise<Outcome>;
};

export type JsonSchema = Record<string, unknown>;

export type ToolAnnotations = {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  openWorldHint: false;
  idempotentHint?: true;
};

/** O que os adaptadores leem. */
export type DefinedTool = {
  name: string;
  title: string;
  description: string;
  set: ToolSet;
  category: ToolCategory;
  scope: ToolScope;
  permissions: readonly Permission[];
  confirmation: Confirmation;
  conditionalConfirmation: boolean;
  external: boolean;
  hourlyLimit: number | null;
  approval: ToolSpec<ToolInput, ToolRoutes>["approval"] | null;
  preview: ToolPreview<Record<string, unknown>> | null;
  routes: ToolRoutes;
  inputSchema: z.ZodObject<ToolInput>;
  /** O contrato portátil, calculado uma vez. */
  jsonSchema: JsonSchema;
  annotations: ToolAnnotations;
  execute(ctx: ToolContext, args: Record<string, unknown>): Promise<Outcome>;
};
