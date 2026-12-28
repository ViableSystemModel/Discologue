import { createMemo, For, Show } from "solid-js";
import {
  type Voice,
  type StateVariableDef,
  STATE_TYPE_META,
} from "~/domain/schema";

interface StateVariableSelectProps {
  stateSchema: ReadonlyArray<StateVariableDef>;
  voices: ReadonlyArray<Voice>;
  value: string;
  onChange: (key: string) => void;
  class?: string;
}

export function StateVariableSelect(props: StateVariableSelectProps) {
  const voiceNameMap = createMemo(() => {
    const map = new Map<string, string>();
    for (const s of props.voices) map.set(s.id, s.name);
    return map;
  });

  const grouped = createMemo(() => {
    const globalVars: StateVariableDef[] = [];
    const charVars: StateVariableDef[] = [];
    const convVars: StateVariableDef[] = [];

    for (const def of props.stateSchema) {
      if (def.scope === "global") globalVars.push(def);
      else if (def.scope === "character") charVars.push(def);
      else convVars.push(def);
    }

    return { globalVars, charVars, convVars };
  });

  const formatLabel = (def: StateVariableDef) => {
    const typeShort = STATE_TYPE_META[def.type].short;
    if (def.scope === "character") {
      const spkName = def.voiceId ? voiceNameMap().get(def.voiceId) : undefined;
      const shortSpk = spkName ? spkName.split(/\s+/)[0] : "unassigned";
      return `${def.key} · ${shortSpk} (${typeShort})`;
    }
    return `${def.key} (${typeShort})`;
  };

  const hasCurrent = () =>
    props.stateSchema.some((d) => d.key === props.value);

  return (
    <select
      value={props.value}
      onChange={(e) => props.onChange(e.currentTarget.value)}
      class={
        props.class ??
        "min-w-0 flex-1 rounded-[2px] border border-bone-300/20 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-100 outline-none focus:border-psyche-400"
      }
    >
      <Show when={!hasCurrent() && props.value}>
        <option value={props.value} selected>
          {props.value} (undefined!)
        </option>
      </Show>
      <Show when={grouped().globalVars.length > 0}>
        <optgroup label="Global State">
          <For each={grouped().globalVars}>
            {(def) => (
              <option value={def.key} selected={props.value === def.key}>
                {formatLabel(def)}
              </option>
            )}
          </For>
        </optgroup>
      </Show>
      <Show when={grouped().charVars.length > 0}>
        <optgroup label="Character State">
          <For each={grouped().charVars}>
            {(def) => (
              <option value={def.key} selected={props.value === def.key}>
                {formatLabel(def)}
              </option>
            )}
          </For>
        </optgroup>
      </Show>
      <Show when={grouped().convVars.length > 0}>
        <optgroup label="Conversation State">
          <For each={grouped().convVars}>
            {(def) => (
              <option value={def.key} selected={props.value === def.key}>
                {formatLabel(def)}
              </option>
            )}
          </For>
        </optgroup>
      </Show>
    </select>
  );
}
