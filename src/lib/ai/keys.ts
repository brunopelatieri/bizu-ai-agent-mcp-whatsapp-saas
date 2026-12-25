import type { AiKeyOrigin } from "@/lib/ai/constants";
import type { AiProviderModule } from "@/lib/ai/types";
import { getEnv } from "@/lib/env";

/**
 * Único arquivo que lê chave de provedor. Fora daqui a chave só existe dentro de `AiKey`: `JSON`,
 * `console` e o log não a mostram, e quem a abre é `run.ts`, na hora de criar o modelo.
 */
export type AiKey = {
  readonly origin: AiKeyOrigin;
  readonly provider: string;
  reveal(): string;
};

const sealed = (origin: AiKeyOrigin, provider: string, secret: string): AiKey => ({
  origin,
  provider,
  reveal: () => secret,
});

/** A chave da plataforma do provedor, ou `null` se a variável está vazia. */
export function platformKey(provider: Pick<AiProviderModule, "id" | "envKey">): AiKey | null {
  const secret = getEnv()[provider.envKey];

  return secret ? sealed("platform", provider.id, secret) : null;
}

export type TenantKeyState =
  | { status: "absent" }
  | { status: "active"; key: AiKey }
  | { status: "invalid" };

/**
 * Chave própria da organização. A tabela `ai_provider_key` chega na fase AC7; até lá nenhuma
 * organização tem chave. `invalid` já existe no contrato porque a regra que depende dele é de
 * dinheiro: chave própria recusada **nunca** cai para a da plataforma (`resolve.ts`).
 */
export async function tenantKey(_tenantId: string, _provider: string): Promise<TenantKeyState> {
  return { status: "absent" };
}
