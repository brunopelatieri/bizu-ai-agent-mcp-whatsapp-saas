import { useState } from "react";
import { Link } from "react-router";
import { type FindMatch, useKnowledgeMutation } from "@/components/knowledge/knowledge-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

/** Busca por texto exato, para atender pedido de titular. O texto vai no corpo, nunca na URL. */
export function FindCard({ baseId }: { baseId: string }) {
  const find = useKnowledgeMutation<{ matches: FindMatch[] }>();
  const [text, setText] = useState("");

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Buscar texto exato</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p className="text-muted-foreground">
          Procura um nome, e-mail ou número nos documentos desta base, para atender pedido de
          titular.
        </p>
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            find.mutate({ path: `/bases/${baseId}/find`, method: "POST", body: { text } });
          }}
        >
          <Input
            aria-label="Texto a procurar"
            value={text}
            maxLength={200}
            onChange={(event) => setText(event.target.value)}
          />
          <Button type="submit" variant="outline" disabled={find.isPending || text.trim().length < 3}>
            Procurar
          </Button>
        </form>
        {find.data ? (
          find.data.matches.length === 0 ? (
            <p className="text-muted-foreground">Nada encontrado.</p>
          ) : (
            <ul className="divide-y divide-border">
              {find.data.matches.map((match) => (
                <li key={`${match.documentId}:${match.seq}`} className="space-y-1 py-2">
                  <Link
                    to={`/app/conhecimento/${baseId}/${match.documentId}`}
                    className="font-medium text-primary hover:underline"
                  >
                    {match.title}
                  </Link>
                  <p className="line-clamp-3 whitespace-pre-wrap text-muted-foreground">
                    {match.content}
                  </p>
                </li>
              ))}
            </ul>
          )
        ) : null}
      </CardContent>
    </Card>
  );
}
