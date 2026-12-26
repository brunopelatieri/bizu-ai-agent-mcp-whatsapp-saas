import type { EmbeddingModel, LanguageModel, streamText } from "ai";
import type { AiModelRow } from "@/db/schema/ai";
import type { AiErrorCode } from "@/lib/ai/errors";
import type { AiKey } from "@/lib/ai/keys";
import type { AiSurface, ReasoningLevel } from "@/lib/ai/constants";
import type { Env } from "@/lib/env";

export type ProviderOptions = NonNullable<Parameters<typeof streamText>[0]["providerOptions"]>;

/** `provedor:id-do-modelo`, como a conversa guarda (C4). */
export type ModelRef = `${string}:${string}`;

/** Vetor de um documento a indexar ou de uma pergunta a procurar. Há provedor que distingue. */
export type EmbeddingKind = "document" | "query";

export type KeyCheck = "ok" | "invalid" | "unavailable";

/**
 * Um provedor de IA: uma pasta em `providers/<id>/` cujo `index.ts` exporta
 * `default: AiProviderModule`. O módulo **não lê o ambiente** e **não registra ferramenta executada
 * pelo provedor** (busca na web, execução de código, leitura de URL).
 */
export type AiProviderModule = {
  /** Minúsculas, o mesmo nome da pasta. */
  id: string;
  label: string;
  /** Nome da variável da chave da plataforma. Quem a lê é `keys.ts`. */
  envKey: Extract<keyof Env, `AI_${string}_API_KEY`>;
  /**
   * Instância do AI SDK com a chave e o endereço do provedor **explícitos**: os pacotes leem os dois
   * do ambiente se faltarem, e uma variável esquecida mandaria a chave a outro servidor.
   */
  createModel(input: { apiKey: string; modelId: string }): LanguageModel;
  /** Opções do pedido: privacidade, roteamento, raciocínio. */
  requestOptions(input: {
    model: AiModelRow;
    hasTools: boolean;
    tenantTag: string | null;
    /** Só vale em modelo com a capacidade `reasoning`. Ausente: `low`. */
    reasoning?: ReasoningLevel;
  }): ProviderOptions;
  /**
   * Marca de cache posta no bloco de instruções quando o modelo tem `prompt_cache`. Ausente: o cache
   * do provedor é automático.
   */
  cacheMark?: ProviderOptions;
  /** Erro do provedor para código estável. Nunca devolve nem registra o corpo. */
  classifyError(error: unknown): AiErrorCode;
  /**
   * O erro é **suspeita** de chave recusada? Só dispara `validateKey`: nem todo provedor usa 401, e
   * na xAI qualquer 400 é ambíguo.
   */
  suspectsKey(error: unknown): boolean;
  /** Chamada barata, sem custo, a um endereço que **exige** a chave. */
  validateKey(apiKey: string): Promise<KeyCheck>;
  /** Custo real informado pelo provedor em um passo, em milionésimos de dólar. */
  readCost?(providerMetadata: unknown): bigint | null;
  /**
   * Modelo de vetores, com chave e endereço explícitos como em `createModel`. Ausente: o provedor não
   * tem. `dimensions` é o tamanho pedido; `embedMany` o repassa, e o módulo cujo provedor ignora a
   * opção da chamada o fixa aqui.
   */
  createEmbeddingModel?(input: { apiKey: string; modelId: string; dimensions: number }): EmbeddingModel;
  /** Opções de cada chamada de vetores (a dica de documento ou pergunta). */
  embeddingOptions?(input: { kind: EmbeddingKind }): ProviderOptions;
};

/** O modelo, o provedor e a chave que vão rodar. Sai só de `resolve.ts`. */
export type ResolvedModel = {
  model: AiModelRow;
  provider: AiProviderModule;
  key: AiKey;
  surface: AiSurface;
  tenantId: string | null;
};

/** O modelo de vetores, o provedor e a chave que vão rodar. Sai só de `resolveEmbedding`. */
export type ResolvedEmbedding = {
  model: AiModelRow;
  provider: AiProviderModule & Required<Pick<AiProviderModule, "createEmbeddingModel">>;
  key: AiKey;
  tenantId: string;
};
