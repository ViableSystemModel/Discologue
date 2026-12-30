import { createMemo, For, Show } from "solid-js";
import {
  type KnownCheck, type References, type StateVariable, STATE_TYPE_META, checkLabel, usable, variableLabel,
} from "~/domain/schema";

interface ReferenceSelectProps {
  known: References;
  /** What's picked, or null when nothing is yet. */
  value: Reference | null;
  onPickVariable: (variable: StateVariable) => void;
  onPickCheck: (check: KnownCheck) => void;
  class?: string;
}

type Reference = { variableId: string } | { checkId: string };

/** Apart from each other, as a State Variable may have the same id as a Skill Check. */
const keyOf = (reference: Reference | null) =>
  reference === null ? "" : "checkId" in reference ? `check ${reference.checkId}` : `variable ${reference.variableId}`;

const GROUPS = [
  { scope: "global", label: "Global State" },
  { scope: "character", label: "Character State" },
  { scope: "conversation", label: "Conversation State" },
] as const;

/** Picks what a Condition or State Mutation is about: a State Variable or a Skill Check. */
export function ReferenceSelect(props: ReferenceSelectProps) {
  const variables = createMemo(() => usable([...props.known.variables.values()]));
  const checks = createMemo(() => usable([...props.known.checks.values()]));
  /** Set when what's picked can't be picked again: it's deleted, or nothing was picked yet. */
  const lost = () => {
    const { value } = props;
    if (value && "checkId" in value) {
      return checks().some(({ id }) => id === value.checkId) ? undefined : checkLabel(value.checkId, props.known.checks);
    }
    const id = value && value.variableId;
    return variables().some((variable) => variable.id === id) ? undefined : variableLabel(id, props.known.variables);
  };
  const isPicked = (reference: Reference) => keyOf(props.value) === keyOf(reference);

  return (
    <select
      aria-label="State Variable or Skill Check"
      value={keyOf(props.value)}
      onChange={(e) => {
        const key = e.currentTarget.value;
        const variable = variables().find(({ id }) => keyOf({ variableId: id }) === key);
        if (variable) return props.onPickVariable(variable);
        const check = checks().find(({ id }) => keyOf({ checkId: id }) === key);
        if (check) props.onPickCheck(check);
      }}
      class={
        props.class ??
        "min-w-0 flex-1 rounded-[2px] border border-bone-300/20 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-100 outline-none focus:border-psyche-400"
      }
    >
      <Show when={lost()}>
        {(label) => <option value={keyOf(props.value)} selected>{label()}</option>}
      </Show>
      <For each={GROUPS}>
        {(group) => {
          const members = () => variables().filter((variable) => variable.scope === group.scope);
          return (
            <Show when={members().length > 0}>
              <optgroup label={group.label}>
                <For each={members()} keyed={(variable) => variable.id}>
                  {(variable) => (
                    <option value={keyOf({ variableId: variable().id })} selected={isPicked({ variableId: variable().id })}>
                      {variable().label} ({STATE_TYPE_META[variable().type].short})
                    </option>
                  )}
                </For>
              </optgroup>
            </Show>
          );
        }}
      </For>
      <Show when={checks().length > 0}>
        <optgroup label="Skill Checks">
          <For each={checks()} keyed={(check) => check.id}>
            {(check) => (
              <option value={keyOf({ checkId: check().id })} selected={isPicked({ checkId: check().id })}>
                {check().name} ({check().skillName ?? "no skill"})
              </option>
            )}
          </For>
        </optgroup>
      </Show>
    </select>
  );
}
