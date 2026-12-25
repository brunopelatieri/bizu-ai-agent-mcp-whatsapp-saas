import { zodResolver } from "@hookform/resolvers/zod";
import type { ReactNode } from "react";
import { type FieldPath, useForm } from "react-hook-form";
import type { z } from "zod";
import { Field } from "@/components/admin/field";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { AI_CAPABILITY_LABELS, aiCapabilities } from "@/lib/ai/constants";
import {
  type AdminAiModel,
  type AdminAiProvider,
  type AiModelFields,
  aiModelFieldsSchema,
} from "@/lib/schemas/ai";

type FormInput = z.input<typeof aiModelFieldsSchema>;

const NEW_MODEL: FormInput = {
  provider: "",
  modelId: "",
  label: "",
  enabled: true,
  isDefault: false,
  capabilities: ["tools"],
  contextTokens: 128_000,
  maxOutputTokens: 4_096,
  inputUsdPerMtok: null,
  outputUsdPerMtok: null,
  cacheReadUsdPerMtok: null,
  cacheWriteUsdPerMtok: null,
  fallbackModelId: null,
  portalAllowed: false,
};

/** Campo vazio é `null` (sem preço, sem reserva), nunca zero. */
const emptyAsNull = (value: unknown) => (value === "" || value == null ? null : value);
const toNumber = (value: unknown) => (emptyAsNull(value) === null ? null : Number(value));

const SELECT_CLASS =
  "h-8 w-full rounded-lg border border-input bg-background px-2.5 text-sm disabled:opacity-50";

export function ModelForm({
  model,
  models,
  providers,
  onSubmit,
  onCancel,
}: {
  model: AdminAiModel | null;
  models: AdminAiModel[];
  providers: AdminAiProvider[];
  onSubmit: (values: AiModelFields) => void;
  onCancel: () => void;
}) {
  const { register, handleSubmit, formState } = useForm<FormInput, unknown, AiModelFields>({
    resolver: zodResolver(aiModelFieldsSchema),
    defaultValues: model ? fieldsOf(model) : NEW_MODEL,
  });

  const field = (
    name: FieldPath<FormInput>,
    label: string,
    render: (id: string) => ReactNode,
    hint?: string,
  ) => {
    const error = formState.errors[name as keyof FormInput]?.message;
    return (
      <Field
        label={label}
        hint={error ? <span className="text-destructive">{error}</span> : hint}
      >
        {render}
      </Field>
    );
  };
  const text = (name: "modelId" | "label", label: string, hint?: string) =>
    field(name, label, (id) => <Input id={id} {...register(name)} />, hint);
  const number = (name: NumericField, label: string, hint?: string) =>
    field(
      name,
      label,
      (id) => (
        <Input
          id={id}
          type="number"
          min={0}
          step="any"
          {...register(name, { setValueAs: toNumber })}
        />
      ),
      hint,
    );

  return (
    <Card>
      <CardHeader>
        <CardTitle>{model ? `Editar ${model.label}` : "Cadastrar modelo"}</CardTitle>
      </CardHeader>
      <CardContent>
        <form className="grid gap-4" noValidate onSubmit={handleSubmit(onSubmit)}>
          <div className="grid gap-4 sm:grid-cols-3">
            {field("provider", "Provedor", (id) =>
              model ? (
                <Input id={id} value={model.provider} readOnly />
              ) : (
                <select id={id} className={SELECT_CLASS} {...register("provider")}>
                  <option value="">
                    {providers.length === 0 ? "Nenhum provedor ativo" : "Escolha"}
                  </option>
                  {providers.map(({ id: value, label }) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              ),
            )}
            {text("modelId", "Id no provedor", "Exatamente como o provedor escreve.")}
            {text("label", "Nome para as pessoas")}
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            {number("contextTokens", "Janela de contexto (tokens)")}
            {number("maxOutputTokens", "Saída máxima (tokens)")}
            {field("fallbackModelId", "Modelo reserva", (id) => (
              <select
                id={id}
                className={SELECT_CLASS}
                {...register("fallbackModelId", { setValueAs: emptyAsNull })}
              >
                <option value="">Nenhum</option>
                {models
                  .filter((other) => other.id !== model?.id)
                  .map((other) => (
                    <option key={other.id} value={other.id}>
                      {other.label}
                    </option>
                  ))}
              </select>
            ), "Usado quando este falha antes de responder.")}
          </div>

          <fieldset className="grid gap-4 sm:grid-cols-4">
            <legend className="mb-1 text-sm font-medium">
              Preço em US$ por milhão de tokens{" "}
              <span className="font-normal text-muted-foreground">(vazio = desconhecido)</span>
            </legend>
            {number("inputUsdPerMtok", "Entrada")}
            {number("outputUsdPerMtok", "Saída")}
            {number("cacheReadUsdPerMtok", "Leitura de cache", "Vazio cobra como entrada.")}
            {number("cacheWriteUsdPerMtok", "Escrita de cache", "Vazio cobra como entrada.")}
          </fieldset>

          <fieldset className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
            <legend className="mb-1 font-medium">Capacidades</legend>
            {aiCapabilities.map((capability) => (
              <label key={capability} className="flex items-center gap-2">
                <input type="checkbox" value={capability} {...register("capabilities")} />
                {AI_CAPABILITY_LABELS[capability]}
              </label>
            ))}
          </fieldset>

          <div className="flex flex-wrap gap-x-4 gap-y-2 text-sm">
            <label className="flex items-center gap-2">
              <input type="checkbox" {...register("enabled")} />
              Ligado
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" {...register("isDefault")} />
              Padrão da plataforma (substitui o atual)
            </label>
            <label className="flex items-center gap-2">
              <input type="checkbox" {...register("portalAllowed")} />
              Permitido no portal dos clientes
            </label>
          </div>

          <div className="flex gap-2">
            <Button type="submit">Salvar</Button>
            <Button type="button" variant="outline" onClick={onCancel}>
              Cancelar
            </Button>
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

type NumericField =
  | "contextTokens"
  | "maxOutputTokens"
  | "inputUsdPerMtok"
  | "outputUsdPerMtok"
  | "cacheReadUsdPerMtok"
  | "cacheWriteUsdPerMtok";

function fieldsOf(model: AdminAiModel): FormInput {
  const { id: _id, available: _available, priced: _priced, ...fields } = model;
  return fields;
}
