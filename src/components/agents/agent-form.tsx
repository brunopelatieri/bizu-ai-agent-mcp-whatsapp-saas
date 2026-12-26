import { Plus, Trash2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Field } from "@/components/admin/field";
import { SELECT_CLASS } from "@/components/agents/agent-fields";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import {
  AGENT_LIMITS,
  AGENT_SURFACE_LABELS,
  agentReasoningLevels,
  agentSurfaces,
} from "@/lib/agents/limits";
import type { AgentDefinition, AgentOptions } from "@/lib/schemas/agent";

type BlockProps = {
  definition: AgentDefinition;
  change: (changes: Partial<AgentDefinition>) => void;
  disabled: boolean;
};

function Block({
  title,
  disabled,
  children,
}: {
  title: string;
  disabled: boolean;
  children: ReactNode;
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
      </CardHeader>
      <CardContent>
        <fieldset disabled={disabled} className="space-y-3 text-sm">
          {children}
        </fieldset>
      </CardContent>
    </Card>
  );
}

const Check = ({
  checked,
  onChange,
  children,
  disabled,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
  disabled?: boolean;
}) => (
  <label className="flex items-start gap-2">
    <input
      type="checkbox"
      className="mt-1"
      checked={checked}
      disabled={disabled}
      onChange={(event) => onChange(event.target.checked)}
    />
    <span>{children}</span>
  </label>
);

/** Número opcional: vazio vira `null` (ou some), texto que não é número não muda nada. */
const numberOr = (value: string) => {
  const parsed = Number(value.replace(",", "."));

  return value.trim() === "" || !Number.isFinite(parsed) ? null : parsed;
};

export function InstructionsBlock({ definition, change, disabled }: BlockProps) {
  return (
    <Block title="Instruções" disabled={disabled}>
      <Textarea
        aria-label="Instruções"
        className="min-h-56"
        value={definition.instructions}
        maxLength={AGENT_LIMITS.instructions}
        onChange={(event) => change({ instructions: event.target.value })}
      />
      <p className="text-xs text-muted-foreground">
        {definition.instructions.length} de {AGENT_LIMITS.instructions} caracteres. Não escreva senha
        nem chave aqui: quem vê os agentes lê as instruções.
      </p>
    </Block>
  );
}

export function ModelBlock({
  definition,
  change,
  disabled,
  options,
}: BlockProps & { options: AgentOptions }) {
  const { params } = definition;
  const chosen = options.models.find((model) => model.ref === definition.model);
  const fallback = options.models.find((model) => model.isDefault);
  const reasoning = (chosen ?? (definition.model ? undefined : fallback))?.reasoning;
  const setParam = <K extends keyof AgentDefinition["params"]>(
    key: K,
    value: AgentDefinition["params"][K] | null,
  ) => {
    const next = { ...params };
    if (value === null || value === undefined) delete next[key];
    else next[key] = value;
    change({ params: next });
  };

  return (
    <Block title="Modelo" disabled={disabled}>
      <Field label="Modelo">
        {(id) => (
          <select
            id={id}
            className={SELECT_CLASS}
            value={definition.model ?? ""}
            onChange={(event) => change({ model: event.target.value || null })}
          >
            <option value="">
              Padrão da organização{fallback ? ` (${fallback.label})` : ""}
            </option>
            {options.models.map((model) => (
              <option key={model.ref} value={model.ref}>
                {model.label}
              </option>
            ))}
            {definition.model && !chosen ? (
              <option value={definition.model}>{definition.model} (indisponível)</option>
            ) : null}
          </select>
        )}
      </Field>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Temperatura (0 a 1)">
          {(id) => (
            <Input
              id={id}
              type="number"
              min={0}
              max={1}
              step={0.1}
              value={params.temperature ?? ""}
              onChange={(event) => setParam("temperature", numberOr(event.target.value))}
            />
          )}
        </Field>
        <Field label="Tamanho máximo da resposta">
          {(id) => (
            <Input
              id={id}
              type="number"
              min={1}
              max={options.ceilings.maxOutputTokens}
              value={params.maxOutputTokens ?? ""}
              placeholder="Padrão"
              onChange={(event) => setParam("maxOutputTokens", numberOr(event.target.value))}
            />
          )}
        </Field>
        {reasoning || params.reasoning ? (
          <Field label="Raciocínio">
            {(id) => (
              <select
                id={id}
                className={SELECT_CLASS}
                value={params.reasoning ?? ""}
                onChange={(event) =>
                  setParam(
                    "reasoning",
                    (event.target.value || null) as AgentDefinition["params"]["reasoning"] | null,
                  )
                }
              >
                <option value="">Padrão</option>
                {agentReasoningLevels.map((level) => (
                  <option key={level} value={level}>
                    {{ off: "Desligado", low: "Baixo", medium: "Médio", high: "Alto" }[level]}
                  </option>
                ))}
              </select>
            )}
          </Field>
        ) : null}
      </div>
    </Block>
  );
}

export function ToolsBlock({
  definition,
  change,
  disabled,
  options,
}: BlockProps & { options: AgentOptions }) {
  const toggle = (field: "toolSets" | "tools" | "excludeTools", value: string, on: boolean) =>
    change({
      [field]: on ? [...definition[field], value] : definition[field].filter((item) => item !== value),
    });
  const registered = options.toolSets.some((set) => set.tools.length > 0);

  return (
    <Block title="Ferramentas" disabled={disabled}>
      {registered ? null : (
        <p className="text-muted-foreground">
          Este servidor ainda não tem ferramentas registradas. Um agente com conjuntos marcados fica
          em rascunho: só dá para publicar sem ferramentas.
        </p>
      )}
      {options.toolSets.map((set) => (
        <div key={set.id} className="space-y-1">
          <Check
            checked={definition.toolSets.includes(set.id)}
            onChange={(on) => toggle("toolSets", set.id, on)}
          >
            {set.label}
            {set.allowed ? null : (
              <span className="text-xs text-muted-foreground"> · fora do teto da organização</span>
            )}
          </Check>
          {set.tools.length > 0 ? (
            <div className="ml-6 space-y-1">
              {set.tools.map((tool) => {
                const bySet = definition.toolSets.includes(set.id);

                return (
                  <Check
                    key={tool.name}
                    checked={
                      bySet
                        ? !definition.excludeTools.includes(tool.name)
                        : definition.tools.includes(tool.name)
                    }
                    onChange={(on) =>
                      bySet ? toggle("excludeTools", tool.name, !on) : toggle("tools", tool.name, on)
                    }
                  >
                    {tool.title}
                  </Check>
                );
              })}
            </div>
          ) : null}
        </div>
      ))}
    </Block>
  );
}

/** Bases de conhecimento: some quando o módulo não tem o que oferecer e nada foi escolhido. */
export function KnowledgeBlock({
  definition,
  change,
  disabled,
  options,
}: BlockProps & { options: AgentOptions }) {
  const chosen = definition.knowledgeBaseIds;
  if (options.knowledgeBases.length === 0 && chosen.length === 0) return null;

  const known = new Set(options.knowledgeBases.map((base) => base.id));
  const full = chosen.length >= AGENT_LIMITS.knowledgeBases;
  const toggle = (id: string, on: boolean) =>
    change({ knowledgeBaseIds: on ? [...chosen, id] : chosen.filter((item) => item !== id) });

  return (
    <Block title="Conhecimento" disabled={disabled}>
      <p className="text-muted-foreground">
        Bases que o agente consulta, até {AGENT_LIMITS.knowledgeBases}.
      </p>
      {options.knowledgeBases.map((base) => (
        <Check
          key={base.id}
          checked={chosen.includes(base.id)}
          disabled={full && !chosen.includes(base.id)}
          onChange={(on) => toggle(base.id, on)}
        >
          {base.name}
          <span className="text-xs text-muted-foreground">
            {" "}
            · {base.audience === "external" ? "responde clientes" : "interna"}
          </span>
        </Check>
      ))}
      {chosen
        .filter((id) => !known.has(id))
        .map((id) => (
          <Check key={id} checked onChange={(on) => toggle(id, on)}>
            Base indisponível
          </Check>
        ))}
    </Block>
  );
}

/** Apelido sugerido a partir do nome: minúsculas, números e `_`, começando por letra. */
function aliasOf(name: string) {
  const base = name
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+|_+$/g, "")
    .slice(0, AGENT_LIMITS.alias);

  return base || "agente";
}

export function SubagentsBlock({
  definition,
  change,
  disabled,
  options,
}: BlockProps & { options: AgentOptions }) {
  const [picked, setPicked] = useState("");
  const chosen = new Set(definition.subagents.map((sub) => sub.agentId));
  const available = options.subagents.filter((item) => !chosen.has(item.id));
  const update = (index: number, changes: Partial<AgentDefinition["subagents"][number]>) =>
    change({
      subagents: definition.subagents.map((sub, position) =>
        position === index ? { ...sub, ...changes } : sub,
      ),
    });

  function add() {
    const target = options.subagents.find((item) => item.id === picked);
    if (!target) return;

    change({
      subagents: [
        ...definition.subagents,
        { agentId: target.id, alias: aliasOf(target.name), description: "" },
      ],
    });
    setPicked("");
  }

  return (
    <Block title="Sub-agentes" disabled={disabled}>
      <p className="text-muted-foreground">
        Outros agentes publicados que este pode consultar. Um sub-agente só lê: nunca grava.
      </p>
      {definition.subagents.map((sub, index) => (
        <div key={sub.agentId} className="grid gap-2 rounded-lg border border-border p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium">
              {options.subagents.find((item) => item.id === sub.agentId)?.name ??
                "Agente indisponível"}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label="Tirar sub-agente"
              onClick={() =>
                change({
                  subagents: definition.subagents.filter((_, position) => position !== index),
                })
              }
            >
              <Trash2 />
            </Button>
          </div>
          <Field label="Apelido (minúsculas, números e _)">
            {(id) => (
              <Input
                id={id}
                value={sub.alias}
                maxLength={AGENT_LIMITS.alias}
                onChange={(event) => update(index, { alias: event.target.value })}
              />
            )}
          </Field>
          <Field label="Quando consultar">
            {(id) => (
              <Input
                id={id}
                value={sub.description}
                maxLength={AGENT_LIMITS.subagentDescription}
                onChange={(event) => update(index, { description: event.target.value })}
              />
            )}
          </Field>
        </div>
      ))}
      {available.length > 0 && definition.subagents.length < AGENT_LIMITS.subagents ? (
        <div className="flex gap-2">
          <select
            aria-label="Agente a adicionar"
            className={SELECT_CLASS}
            value={picked}
            onChange={(event) => setPicked(event.target.value)}
          >
            <option value="">Escolha um agente</option>
            {available.map((item) => (
              <option key={item.id} value={item.id}>
                {item.name}
              </option>
            ))}
          </select>
          <Button type="button" variant="outline" disabled={!picked} onClick={add}>
            <Plus /> Adicionar
          </Button>
        </div>
      ) : null}
    </Block>
  );
}

export function LimitsBlock({
  definition,
  change,
  disabled,
  options,
}: BlockProps & { options: AgentOptions }) {
  const { limits } = definition;
  const { ceilings } = options;
  const set = (changes: Partial<AgentDefinition["limits"]>) =>
    change({ limits: { ...limits, ...changes } });

  return (
    <Block title="Limites por execução" disabled={disabled}>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label={`Passos (até ${ceilings.maxSteps})`}>
          {(id) => (
            <Input
              id={id}
              type="number"
              min={1}
              max={ceilings.maxSteps}
              value={limits.maxSteps}
              onChange={(event) => {
                const value = numberOr(event.target.value);
                if (value !== null && value >= 1) set({ maxSteps: Math.round(value) });
              }}
            />
          )}
        </Field>
        <Field label={`Custo máximo (US$, até ${ceilings.budgetMicroUsd / 1e6})`}>
          {(id) => (
            <Input
              id={id}
              type="number"
              min={0.01}
              step={0.01}
              placeholder="Teto da plataforma"
              value={limits.budgetMicroUsd === null ? "" : limits.budgetMicroUsd / 1e6}
              onChange={(event) => {
                const value = numberOr(event.target.value);
                set({ budgetMicroUsd: value === null ? null : Math.round(value * 1e6) });
              }}
            />
          )}
        </Field>
        <Field label={`Tempo (segundos, até ${ceilings.timeoutS})`}>
          {(id) => (
            <Input
              id={id}
              type="number"
              min={1}
              max={ceilings.timeoutS}
              placeholder="Teto da plataforma"
              value={limits.timeoutS ?? ""}
              onChange={(event) => {
                const value = numberOr(event.target.value);
                set({ timeoutS: value === null ? null : Math.round(value) });
              }}
            />
          )}
        </Field>
      </div>
    </Block>
  );
}

const EMPTY_REPLY: NonNullable<AgentDefinition["reply"]> = {
  disclosure: "",
  allowedLinkHosts: [],
  allowedContacts: [],
  maxChars: AGENT_LIMITS.replyMaxChars,
  handoffMessage: null,
};

export function SurfacesBlock({ definition, change, disabled }: BlockProps) {
  const external = definition.audience === "external";

  return (
    <Block title="Onde roda" disabled={disabled}>
      {agentSurfaces.map((surface) => (
        <Check
          key={surface}
          checked={definition.surfaces.includes(surface)}
          onChange={(on) =>
            change({
              surfaces: on
                ? [...definition.surfaces, surface]
                : definition.surfaces.filter((item) => item !== surface),
            })
          }
        >
          {AGENT_SURFACE_LABELS[surface]}
        </Check>
      ))}
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Com quem fala">
          {(id) => (
            <select
              id={id}
              className={SELECT_CLASS}
              value={definition.audience}
              onChange={(event) => {
                const audience = event.target.value as AgentDefinition["audience"];
                change({
                  audience,
                  reply: audience === "external" ? (definition.reply ?? EMPTY_REPLY) : null,
                });
              }}
            >
              <option value="internal">Com a equipe</option>
              <option value="external">Com clientes</option>
            </select>
          )}
        </Field>
        <Field label="Registro de contexto">
          {(id) => (
            <select
              id={id}
              className={SELECT_CLASS}
              value={definition.subject ?? ""}
              onChange={(event) =>
                change({ subject: (event.target.value || null) as AgentDefinition["subject"] })
              }
            >
              <option value="">Nenhum</option>
              <option value="customer">Cliente</option>
              <option value="conversation">Conversa</option>
            </select>
          )}
        </Field>
      </div>
      {external ? (
        <p className="text-muted-foreground">
          Falando com clientes, o agente não usa ferramentas nem sub-agentes e roda só em gatilho.
        </p>
      ) : null}
      {definition.surfaces.includes("action") ? (
        <Field label="O que o botão pede (opcional)">
          {(id) => (
            <Input
              id={id}
              value={definition.input?.label ?? ""}
              maxLength={AGENT_LIMITS.inputLabel}
              onChange={(event) =>
                change({
                  input: event.target.value
                    ? { ...definition.input, label: event.target.value }
                    : null,
                })
              }
            />
          )}
        </Field>
      ) : null}
    </Block>
  );
}

const lines = (value: string) =>
  value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

/** Lista de um item por linha: o texto fica livre enquanto se digita. */
function LineList({
  label,
  hint,
  value,
  onChange,
}: {
  label: string;
  hint: string;
  value: string[];
  onChange: (value: string[]) => void;
}) {
  const [text, setText] = useState(value.join("\n"));

  return (
    <Field label={label} hint={hint}>
      {(id) => (
        <Textarea
          id={id}
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            onChange(lines(event.target.value));
          }}
        />
      )}
    </Field>
  );
}

export function ReplyBlock({ definition, change, disabled }: BlockProps) {
  const reply = definition.reply;
  if (definition.audience !== "external" || !reply) return null;

  const set = (changes: Partial<NonNullable<AgentDefinition["reply"]>>) =>
    change({ reply: { ...reply, ...changes } });

  return (
    <Block title="Resposta a clientes" disabled={disabled}>
      <p className="text-muted-foreground">
        O que não estiver nestas listas não é enviado; a conversa passa para uma pessoa.
      </p>
      <Field label="Identificação obrigatória" hint="Vai no começo da primeira mensagem.">
        {(id) => (
          <Input
            id={id}
            value={reply.disclosure}
            maxLength={AGENT_LIMITS.disclosure}
            onChange={(event) => set({ disclosure: event.target.value })}
          />
        )}
      </Field>
      <LineList
        label="Endereços permitidos"
        hint="Um host por linha, sem https://"
        value={reply.allowedLinkHosts}
        onChange={(allowedLinkHosts) => set({ allowedLinkHosts })}
      />
      <LineList
        label="Contatos permitidos"
        hint="Telefones, e-mails, CPF, CNPJ e chaves Pix que a resposta pode citar, um por linha."
        value={reply.allowedContacts}
        onChange={(allowedContacts) => set({ allowedContacts })}
      />
      <Field label="Tamanho máximo da resposta">
        {(id) => (
          <Input
            id={id}
            type="number"
            min={1}
            max={AGENT_LIMITS.replyMaxChars}
            value={reply.maxChars}
            onChange={(event) => {
              const value = numberOr(event.target.value);
              if (value !== null && value >= 1) set({ maxChars: Math.round(value) });
            }}
          />
        )}
      </Field>
      <Field label="Mensagem ao passar para uma pessoa (opcional)">
        {(id) => (
          <Input
            id={id}
            value={reply.handoffMessage ?? ""}
            maxLength={AGENT_LIMITS.handoffMessage}
            onChange={(event) => set({ handoffMessage: event.target.value || null })}
          />
        )}
      </Field>
    </Block>
  );
}
