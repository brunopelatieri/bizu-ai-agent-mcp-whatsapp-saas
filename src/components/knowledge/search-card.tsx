import { useState } from "react";
import { Link } from "react-router";
import { useKnowledgeSearch } from "@/components/knowledge/knowledge-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { type KnowledgeSearchResult, SEARCH_QUERY_MAX } from "@/lib/schemas/knowledge";
import { useAuth } from "@/providers/auth-provider";

const relevance = new Intl.NumberFormat("pt-BR", {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

/** A busca chama um modelo: o servidor a recusa nestes dois casos, e a tela diz por quê. */
function useSearchBlock() {
  const { user, billing } = useAuth();

  if (user?.impersonatedBy) return "O suporte lê os documentos, mas não roda a busca.";
  if (billing?.state === "read_only") {
    return "A organização está em somente leitura: a busca chama um modelo de IA e fica desligada.";
  }

  return null;
}

function Results({ baseId, result }: { baseId: string; result: KnowledgeSearchResult }) {
  // A tela busca só nesta base: fora do teto, nada foi consultado, e "nada encontrado" seria mentira.
  if (result.skippedBases.length > 0) {
    return (
      <p className="text-destructive">
        Esta base passa do teto de trechos por busca e não foi consultada.
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {result.matches.length === 0 ? (
        <p className="text-muted-foreground">Nenhum trecho desta base responde a essa pergunta.</p>
      ) : (
        <ol className="divide-y divide-border">
          {result.matches.map((match, index) => (
            // A lista é substituída inteira a cada busca, e não muda de ordem.
            // biome-ignore lint/suspicious/noArrayIndexKey: ver acima
            <li key={index} className="space-y-1 py-3">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <Link
                  to={`/app/conhecimento/${baseId}/${match.document.id}`}
                  className="font-medium break-words text-primary hover:underline"
                >
                  {match.document.title}
                </Link>
                <span className="text-xs text-muted-foreground">
                  {match.page === undefined ? "" : `Página ${match.page} · `}
                  Relevância {relevance.format(match.relevance)}
                </span>
              </div>
              <p className="break-words whitespace-pre-wrap text-muted-foreground">
                {match.content}
              </p>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** "Testar busca": roda a mesma busca que o assistente e os agentes vão usar, só nesta base. */
export function SearchCard({ baseId, external }: { baseId: string; external: boolean }) {
  const search = useKnowledgeSearch(baseId);
  const blocked = useSearchBlock();
  const [query, setQuery] = useState("");

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Testar busca</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Faça uma pergunta e veja que trechos desta base voltam. A busca é por sentido, não por
          palavra igual.
          {external
            ? " Aqui aparece o que a equipe vê: documento com dado pessoal sem liberação fica fora das respostas a clientes."
            : ""}
        </p>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            search.mutate(query);
          }}
        >
          <Input
            aria-label="Pergunta para testar a busca"
            value={query}
            maxLength={SEARCH_QUERY_MAX}
            disabled={blocked !== null}
            onChange={(event) => setQuery(event.target.value)}
          />
          <Button type="submit" disabled={blocked !== null || search.isPending || !query.trim()}>
            {search.isPending ? "Buscando…" : "Buscar"}
          </Button>
        </form>
        {blocked ? <p className="text-muted-foreground">{blocked}</p> : null}
        <div aria-live="polite">
          {/* Falha não é vazio: o erro aparece como erro, e nunca como "nada encontrado". */}
          {search.isError ? (
            <p role="alert" className="text-destructive">
              {search.error.message}
            </p>
          ) : null}
          {search.data ? <Results baseId={baseId} result={search.data} /> : null}
        </div>
      </CardContent>
    </Card>
  );
}
