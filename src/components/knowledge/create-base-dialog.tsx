import { useState } from "react";
import { Field } from "@/components/admin/field";
import { useEmbeddingModels, useKnowledgeMutation } from "@/components/knowledge/knowledge-api";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { KNOWLEDGE_DESCRIPTION_MAX, KNOWLEDGE_NAME_MAX } from "@/lib/schemas/knowledge";

export const SELECT_CLASS =
  "h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm disabled:opacity-50";

/** Criar base. Ela nasce "só a equipe": responder a clientes é um passo à parte, com senha. */
export function CreateBaseDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const models = useEmbeddingModels(open);
  const create = useKnowledgeMutation("Base criada.");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [model, setModel] = useState("");
  const options = models.data?.embeddingModels ?? [];
  const embeddingModelRef = model || options[0]?.ref || "";

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    await create
      .mutateAsync({
        path: "/bases",
        method: "POST",
        body: { name, description, embeddingModelRef },
      })
      .then(() => {
        setName("");
        setDescription("");
        onClose();
      })
      .catch(() => undefined);
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>Nova base de conhecimento</DialogTitle>
            <DialogDescription>
              Os documentos enviados são preparados pelo modelo de vetores escolhido, que recebe o
              texto deles.
            </DialogDescription>
          </DialogHeader>

          <Field label="Nome">
            {(id) => (
              <Input
                id={id}
                value={name}
                maxLength={KNOWLEDGE_NAME_MAX}
                onChange={(event) => setName(event.target.value)}
              />
            )}
          </Field>
          <Field label="Descrição (opcional)">
            {(id) => (
              <Textarea
                id={id}
                value={description}
                maxLength={KNOWLEDGE_DESCRIPTION_MAX}
                onChange={(event) => setDescription(event.target.value)}
              />
            )}
          </Field>
          <Field
            label="Modelo de vetores"
            hint={
              models.data && options.length === 0
                ? "Nenhum modelo de vetores disponível. Fale com quem administra a plataforma."
                : "Trocar depois prepara todos os documentos de novo."
            }
          >
            {(id) => (
              <select
                id={id}
                className={SELECT_CLASS}
                value={embeddingModelRef}
                onChange={(event) => setModel(event.target.value)}
              >
                {options.map((option) => (
                  <option key={option.ref} value={option.ref}>
                    {option.label}
                  </option>
                ))}
              </select>
            )}
          </Field>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              Cancelar
            </Button>
            <Button
              type="submit"
              disabled={create.isPending || !name.trim() || !embeddingModelRef}
            >
              Criar base
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
