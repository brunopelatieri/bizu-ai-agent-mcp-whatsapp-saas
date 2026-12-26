import { AGENT_RUN_LIMITS } from "@/lib/agents/limits";
import { maskSensitive } from "@/lib/privacy/patterns";

/**
 * A cópia de um texto que o registro guarda: sem chave, CPF, CNPJ nem cartão, sem o que o Postgres não
 * aceita, e cortada. O corte vem depois da máscara: antes, um número partido passaria.
 */
export function storable(text: string, max: number = AGENT_RUN_LIMITS.storedToolText): string {
  const masked = maskSensitive(text.replaceAll("\u0000", ""));

  const kept = masked.length <= max ? masked : `${masked.slice(0, max - 1)}…`;

  // Metade solta de um emoji: do corte, ou já no texto do modelo. O `jsonb` a recusa.
  return kept.replace(/\p{Surrogate}/gu, "\ufffd");
}
