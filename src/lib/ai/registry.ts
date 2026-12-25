import { readdir } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import type { AiProviderModule } from "@/lib/ai/types";
import { getEnv } from "@/lib/env";

/**
 * Registro dos provedores de IA, com a mesma descoberta de `channels/registry.ts`. Um provedor entra
 * em uso quando o id está em `AI_PROVIDERS`; apagar a pasta e tirar o id remove o módulo.
 */

type ModuleFile = { default: AiProviderModule };

/** No app (Vite) o `glob` vira import estático; em `tsx` ele não existe (`loadAiProviders`). */
function discoverStatic(): ModuleFile[] | undefined {
  try {
    return Object.values(import.meta.glob<ModuleFile>("./providers/*/index.ts", { eager: true }));
  } catch {
    return undefined;
  }
}

let discovered = discoverStatic();

/** Só para scripts `tsx`; no app não faz nada. */
export async function loadAiProviders() {
  if (discovered) return;

  const root = path.join(import.meta.dirname, "providers");
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);

  discovered = await Promise.all(
    entries
      .filter((entry) => entry.isDirectory())
      .map(
        (entry) =>
          import(
            /* @vite-ignore */ pathToFileURL(path.join(root, entry.name, "index.ts")).href
          ) as Promise<ModuleFile>,
      ),
  );
}

/** Monta os provedores ativos. Id sem pasta é erro de configuração. */
export function buildRegistry(ids: readonly string[], modules: readonly AiProviderModule[]) {
  const providers = new Map<string, AiProviderModule>();

  for (const id of ids) {
    const found = modules.find((module) => module.id === id);

    if (!found) throw new Error(`AI_PROVIDERS: módulo "${id}" não encontrado.`);
    providers.set(id, found);
  }

  return providers;
}

let registry: Map<string, AiProviderModule> | undefined;

function loadRegistry() {
  registry ??= buildRegistry(
    getEnv().AI_PROVIDERS,
    (discovered ?? []).map((file) => file.default),
  );

  return registry;
}

export function getAiProviders(): AiProviderModule[] {
  return [...loadRegistry().values()];
}

/** O provedor, ou `null` se não está registrado. */
export function findAiProvider(id: string): AiProviderModule | null {
  return loadRegistry().get(id) ?? null;
}

/** Troca os provedores em testes; `undefined` volta aos de `AI_PROVIDERS`. */
export function setAiProvidersForTests(next: AiProviderModule[] | undefined) {
  registry = next && new Map(next.map((provider) => [provider.id, provider]));
}
