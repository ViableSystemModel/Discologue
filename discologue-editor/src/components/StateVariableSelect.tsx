import { createMemo, For, Show } from "solid-js";
import { type StateVariable, type VariableMap, STATE_TYPE_META, usable, variableLabel } from "~/domain/schema";

interface StateVariableSelectProps {
  variables: VariableMap;
  value: string | null;
  onChange: (variable: StateVariable) => void;
  class?: string;
}

const GROUPS = [
  { scope: "global", label: "Global State" },
  { scope: "character", label: "Character State" },
  { scope: "conversation", label: "Conversation State" },
] as const;

export function StateVariableSelect(props: StateVariableSelectProps) {
  const choices = createMemo(() => usable([...props.variables.values()]));
  /** Set when what's chosen can't be chosen again: it's deleted, or nothing was picked yet. */
  const lost = () =>
    choices().some((variable) => variable.id === props.value) ? undefined : variableLabel(props.value, props.variables);

  return (
    <select
      aria-label="State Variable"
      value={props.value ?? ""}
      onChange={(e) => {
        const variable = props.variables.get(e.currentTarget.value);
        if (variable) props.onChange(variable);
      }}
      class={
        props.class ??
        "min-w-0 flex-1 rounded-[2px] border border-bone-300/20 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-100 outline-none focus:border-psyche-400"
      }
    >
      <Show when={lost()}>
        {(label) => <option value={props.value ?? ""} selected>{label()}</option>}
      </Show>
      <For each={GROUPS}>
        {(group) => {
          const members = () => choices().filter((variable) => variable.scope === group.scope);
          return (
            <Show when={members().length > 0}>
              <optgroup label={group.label}>
                <For each={members()} keyed={(variable) => variable.id}>
                  {(variable) => (
                    <option value={variable().id} selected={props.value === variable().id}>
                      {variable().label} ({STATE_TYPE_META[variable().type].short})
                    </option>
                  )}
                </For>
              </optgroup>
            </Show>
          );
        }}
      </For>
    </select>
  );
}
