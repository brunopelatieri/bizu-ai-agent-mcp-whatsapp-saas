import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const TABS = [
  ["definition", "Definição"],
  ["test", "Teste"],
] as const;

/**
 * Definição e teste: duas colunas no computador, abas abaixo de 1024 px. Comparando, o teste pede a
 * largura toda e as abas valem em qualquer tela. Os dois lados ficam montados: trocar não perde nada.
 */
export function EditorColumns({
  definition,
  test,
  compare,
}: {
  definition: ReactNode;
  test: ReactNode;
  compare: boolean;
}) {
  // Comparando, quem acabou de abrir está no teste.
  const [tab, setTab] = useState<(typeof TABS)[number][0]>(compare ? "test" : "definition");
  const [wasComparing, setWasComparing] = useState(compare);
  const id = useId();
  if (wasComparing !== compare) {
    setWasComparing(compare);
    if (compare) setTab("test");
  }
  const hidden = (name: string) => tab !== name && (compare ? "hidden" : "max-lg:hidden");

  return (
    <div className={cn("grid grid-cols-[minmax(0,1fr)] items-start gap-4", !compare && "lg:grid-cols-[repeat(2,minmax(0,1fr))]")}>
      <div className={cn("flex gap-2", !compare && "lg:hidden")}>
        {TABS.map(([name, label]) => (
          <Button
            key={name}
            type="button"
            variant={tab === name ? "default" : "outline"}
            aria-pressed={tab === name}
            aria-controls={`${id}-${name}`}
            onClick={() => setTab(name)}
          >
            {label}
          </Button>
        ))}
      </div>
      <div id={`${id}-definition`} className={cn("min-w-0 space-y-4", hidden("definition"))}>
        {definition}
      </div>
      <div id={`${id}-test`} className={cn("min-w-0", hidden("test"))}>
        {test}
      </div>
    </div>
  );
}
