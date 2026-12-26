import { Field } from "@/components/admin/field";
import { SELECT_CLASS } from "@/components/agents/agent-fields";
import { useAgentVersion } from "@/components/agents/agents-api";
import type { LaneRequest } from "@/components/agents/use-test-lane";
import { Input } from "@/components/ui/input";
import { agentReasoningLevels } from "@/lib/agents/limits";
import type { AgentDetail, AgentOptions, AgentVersionSummary } from "@/lib/schemas/agent";

export type LaneConfig = {
  /** `draft`, `active` ou o id de uma versão antiga. */
  version: string;
  /** Vazio: o da versão. O mesmo vale para os parâmetros. */
  model: string;
  temperature: string;
  reasoning: string;
};

export const DEFAULT_CONFIG: LaneConfig = {
  version: "draft",
  model: "",
  temperature: "",
  reasoning: "",
};

const REASONING_LABELS = { off: "Desligado", low: "Baixo", medium: "Médio", high: "Alto" };

/** O modelo com que o teste roda raciocina? Depende da versão escolhida quando não há troca. */
export function useLaneRequest(agent: AgentDetail, config: LaneConfig, options: AgentOptions | undefined) {
  const old = config.version !== "draft" && config.version !== "active" ? config.version : "";
  const oldVersion = useAgentVersion(agent.id, old);
  const definition = old
    ? oldVersion.data?.version.definition
    : config.version === "active"
      ? agent.activeVersion?.definition
      : agent.draft?.definition;
  const ref = config.model || definition?.model;
  const model = options?.models.find((item) => (ref ? item.ref === ref : item.isDefault));
  const reasoning = Boolean(model?.reasoning);
  const temperature = Number(config.temperature.replace(",", "."));
  const params = {
    ...(config.temperature.trim() && Number.isFinite(temperature) && { temperature }),
    ...(reasoning &&
      config.reasoning && {
        reasoning: config.reasoning as (typeof agentReasoningLevels)[number],
      }),
  };
  const overrides = {
    ...(config.model && { model: config.model }),
    ...(Object.keys(params).length > 0 && { params }),
  };
  const request: LaneRequest = {
    version: config.version === "draft" || config.version === "active" ? config.version : { id: config.version },
    ...(Object.keys(overrides).length > 0 && { overrides }),
  };

  return { request, reasoning };
}

export function LaneFields({
  config,
  onChange,
  agent,
  versions,
  options,
  reasoning,
  disabled,
}: {
  config: LaneConfig;
  onChange: (config: LaneConfig) => void;
  agent: AgentDetail;
  versions: AgentVersionSummary[];
  options: AgentOptions | undefined;
  reasoning: boolean;
  disabled: boolean;
}) {
  const set = (changes: Partial<LaneConfig>) => onChange({ ...config, ...changes });

  return (
    <fieldset disabled={disabled} className="grid min-w-0 gap-2 sm:grid-cols-[repeat(auto-fit,minmax(9rem,1fr))]">
      <Field label="O que testar">
        {(id) => (
          <select
            id={id}
            className={SELECT_CLASS}
            value={config.version}
            onChange={(event) => set({ version: event.target.value })}
          >
            <option value="draft">Rascunho salvo</option>
            {agent.activeVersion ? (
              <option value="active">Versão ativa (v{agent.activeVersion.number})</option>
            ) : null}
            {versions
              .filter((version) => !version.active)
              .map((version) => (
                <option key={version.id} value={version.id}>
                  Versão v{version.number}
                </option>
              ))}
          </select>
        )}
      </Field>
      <Field label="Modelo do teste">
        {(id) => (
          <select
            id={id}
            className={SELECT_CLASS}
            value={config.model}
            onChange={(event) => set({ model: event.target.value })}
          >
            <option value="">O da versão</option>
            {options?.models.map((model) => (
              <option key={model.ref} value={model.ref}>
                {model.label}
              </option>
            ))}
          </select>
        )}
      </Field>
      <Field label="Temperatura (0 a 1)">
        {(id) => (
          <Input
            id={id}
            type="number"
            min={0}
            max={1}
            step={0.1}
            placeholder="A da versão"
            value={config.temperature}
            onChange={(event) => set({ temperature: event.target.value })}
          />
        )}
      </Field>
      {reasoning ? (
        <Field label="Raciocínio">
          {(id) => (
            <select
              id={id}
              className={SELECT_CLASS}
              value={config.reasoning}
              onChange={(event) => set({ reasoning: event.target.value })}
            >
              <option value="">O da versão</option>
              {agentReasoningLevels.map((level) => (
                <option key={level} value={level}>
                  {REASONING_LABELS[level]}
                </option>
              ))}
            </select>
          )}
        </Field>
      ) : null}
    </fieldset>
  );
}
