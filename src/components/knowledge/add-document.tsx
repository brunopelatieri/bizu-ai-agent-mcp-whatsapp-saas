import { useState } from "react";
import { toast } from "sonner";
import { Field } from "@/components/admin/field";
import { useKnowledgeMutation } from "@/components/knowledge/knowledge-api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { KNOWLEDGE_TITLE_MAX } from "@/lib/schemas/knowledge";
import { cn } from "@/lib/utils";

const ACCEPT = ".txt,.md,.csv,.json,.pdf";

/** Enviar documento: arquivos arrastados ou escolhidos, ou um texto digitado. */
export function AddDocument({ baseId }: { baseId: string }) {
  const add = useKnowledgeMutation();
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [over, setOver] = useState(false);
  const path = `/bases/${baseId}/documents`;

  async function send(files: FileList | null) {
    for (const file of Array.from(files ?? [])) {
      const form = new FormData();
      form.set("file", file);
      // Um que falha não impede os outros: o erro já aparece no aviso.
      await add
        .mutateAsync({ path, method: "POST", form })
        .then(() => toast.success(`${file.name} entrou na fila.`))
        .catch(() => undefined);
    }
  }

  async function sendText(event: React.FormEvent) {
    event.preventDefault();
    await add
      .mutateAsync({ path, method: "POST", body: { title, text } })
      .then(() => {
        setTitle("");
        setText("");
        toast.success("Texto na fila.");
      })
      .catch(() => undefined);
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Enviar documento</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <label
          onDragOver={(event) => {
            event.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={(event) => {
            event.preventDefault();
            setOver(false);
            void send(event.dataTransfer.files);
          }}
          className={cn(
            "flex cursor-pointer flex-col items-center gap-1 rounded-lg border border-dashed border-border p-6 text-center text-sm",
            over && "border-primary bg-primary/5",
          )}
        >
          <span className="font-medium">Arraste arquivos ou clique para escolher</span>
          <span className="text-xs text-muted-foreground">
            Texto, Markdown, CSV, JSON ou PDF com texto (digitalizado não serve).
          </span>
          <input
            type="file"
            multiple
            accept={ACCEPT}
            className="sr-only"
            disabled={add.isPending}
            onChange={(event) => {
              void send(event.target.files);
              event.target.value = "";
            }}
          />
        </label>

        <form onSubmit={sendText} className="space-y-3">
          <Field label="Ou escreva um texto: título">
            {(id) => (
              <Input
                id={id}
                value={title}
                maxLength={KNOWLEDGE_TITLE_MAX}
                onChange={(event) => setTitle(event.target.value)}
              />
            )}
          </Field>
          <Field label="Texto">
            {(id) => (
              <Textarea
                id={id}
                rows={5}
                value={text}
                onChange={(event) => setText(event.target.value)}
              />
            )}
          </Field>
          <Button type="submit" disabled={add.isPending || !title.trim() || !text.trim()}>
            Adicionar texto
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
