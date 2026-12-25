import type { KeyCheck } from "@/lib/ai/types";

const PROBE_TIMEOUT_MS = 10_000;

/**
 * Testa uma chave em um endereço que a exige. O pedido não leva parâmetro da pessoa, então 400 ou 401
 * é chave recusada; 403, 429, 5xx e falha de rede não provam nada (`unavailable`). O corpo da resposta
 * não é lido.
 */
export async function probeKey(url: string, headers: Record<string, string>): Promise<KeyCheck> {
  try {
    const response = await fetch(url, {
      headers,
      redirect: "error",
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    await response.body?.cancel();

    if (response.ok) return "ok";
    return response.status === 400 || response.status === 401 ? "invalid" : "unavailable";
  } catch {
    return "unavailable";
  }
}
