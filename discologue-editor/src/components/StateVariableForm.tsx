import { createSignal, For, Show } from "solid-js";
import type { NewStateVariable, Place, Presence, StateVariableChange } from "~/backend/conversation";
import {
  type StateValue,
  type StateVariable,
  type StateVariableScope,
  type StateVariableType,
  type Voice,
  STATE_SCOPE_META,
  coerceValue,
  voiceLabel,
} from "~/domain/schema";
import { createTask } from "~/lib/task";
import { PresenceField } from "./PresenceField";
import { ErrorNote } from "./StatusNote";

interface StateVariableFormProps {
  /** Missing for a new one. */
  variable: StateVariable | undefined;
  voices: ReadonlyArray<Voice>;
  /** Whether the person may add State Variables to the Conversation itself, or only to its Game. */
  canWrite: boolean;
  presence: ReadonlyArray<Presence>;
  onPlace: (place: Place | undefined) => void;
  onCreate: (variable: NewStateVariable) => Promise<void>;
  onUpdate: (variableId: string, change: StateVariableChange) => Promise<void>;
  onClose: () => void;
}

const parseEnumValues = (raw: string) => raw.split(",").map((value) => value.trim()).filter(Boolean);

/**
 * Holds only what the person has changed, as the Voice form does. What a State Variable belongs to
 * and its type can only be chosen for a new one.
 */
export function StateVariableForm(props: StateVariableFormProps) {
  const [name, setName] = createSignal<string>();
  const [description, setDescription] = createSignal<string>();
  const [enumRaw, setEnumRaw] = createSignal<string>();
  const [defaultValue, setDefaultValue] = createSignal<StateValue>();
  const [autoReset, setAutoReset] = createSignal<boolean>();
  const [newType, setNewType] = createSignal<StateVariableType>("boolean");
  const [newScope, setNewScope] = createSignal<StateVariableScope>();
  const [newVoiceId, setNewVoiceId] = createSignal<string>();
  const task = createTask();

  const type = () => props.variable?.type ?? newType();
  const scope = () => props.variable?.scope ?? newScope() ?? (props.canWrite ? "conversation" : "global");
  const voiceId = () => newVoiceId() ?? props.voices[0]?.id;
  const shownEnumRaw = () => enumRaw() ?? props.variable?.enumValues?.join(", ") ?? "neutral, warm, cold";
  const enumValues = () => (type() === "enum" ? parseEnumValues(shownEnumRaw()) : undefined);
  /** Always one that it can have, whatever was typed before the type or values changed. */
  const shownDefault = () =>
    coerceValue(defaultValue() ?? props.variable?.defaultValue ?? "", { type: type(), enumValues: enumValues() });
  const place = (field: string): Place | undefined =>
    props.variable && { subject: "stateVariable", id: props.variable.id, field };

  const save = async () => {
    const variable = props.variable;
    const nextName = name()?.trim().replace(/\s+/g, "_");
    const values = enumValues();
    const work = () => {
      if (!variable) {
        return props.onCreate({
          name: nextName ?? "",
          type: type(),
          scope: scope(),
          voiceId: scope() === "character" ? voiceId() : undefined,
          enumValues: values,
          defaultValue: shownDefault(),
          autoReset: scope() === "conversation" && autoReset(),
          description: description(),
        });
      }
      const changed = <T,>(next: T | undefined, current: T) => (next === current ? undefined : next);
      return props.onUpdate(variable.id, {
        name: changed(nextName, variable.name),
        enumValues: values?.join() === variable.enumValues?.join() ? undefined : values,
        defaultValue: changed(shownDefault(), variable.defaultValue),
        autoReset: changed(autoReset(), variable.autoReset ?? false),
        description: changed(description(), variable.description ?? ""),
      });
    };
    if (await task.run(work, "Saved.")) props.onClose();
  };

  const inputClass =
    "w-full rounded-[2px] border border-bone-300/20 bg-ink-950 px-2 py-1 font-mono text-sm text-bone-100 outline-none focus:border-intellect-400";

  return (
    <div data-own-undo class="space-y-2.5 rounded-[2px] border border-intellect-400/35 bg-ink-850 p-3">
      <div class="flex items-center justify-between">
        <span class="font-mono text-sm font-medium tracking-wider text-intellect-400 uppercase">
          {props.variable ? "Edit State Variable" : "New State Variable"}
        </span>
        <button type="button" class="font-mono text-sm text-bone-300 hover:text-bone-100" onClick={() => props.onClose()}>
          cancel
        </button>
      </div>

      <div class={props.variable ? "" : "grid grid-cols-2 gap-1.5"}>
        <PresenceField place={place("name")} presence={props.presence} onPlace={props.onPlace}>
          <input
            type="text"
            aria-label="Variable name"
            value={name() ?? props.variable?.name ?? ""}
            onInput={(e) => setName(e.currentTarget.value)}
            placeholder="variable_name"
            class={inputClass}
          />
        </PresenceField>
        <Show when={!props.variable}>
          <select
            aria-label="Variable type"
            value={newType()}
            onChange={(e) => {
              setNewType(e.currentTarget.value as StateVariableType);
              setDefaultValue(undefined);
            }}
            class={inputClass}
          >
            <For each={["boolean", "number", "string", "enum"]}>
              {(option) => <option value={option} selected={newType() === option}>{option}</option>}
            </For>
          </select>
        </Show>
      </div>

      <Show when={!props.variable}>
        <div class="grid grid-cols-3 gap-1">
          <For each={["global", "character", "conversation"] as const}>
            {(option) => {
              const meta = STATE_SCOPE_META[option];
              const chosen = () => scope() === option;
              return (
                <button
                  type="button"
                  aria-pressed={chosen() ? "true" : "false"}
                  disabled={(option === "conversation" && !props.canWrite) || (option === "character" && props.voices.length === 0)}
                  class={`rounded-[2px] border py-1 font-mono text-sm uppercase transition disabled:opacity-40 ${
                    chosen() ? "text-bone-100" : "border-bone-300/20 bg-ink-950 text-bone-400 hover:text-bone-200"
                  }`}
                  style={chosen() ? { background: meta.bg, "border-color": meta.border, color: meta.color } : undefined}
                  onClick={() => setNewScope(option)}
                >
                  {meta.label}
                </button>
              );
            }}
          </For>
        </div>

        <Show when={scope() === "character"}>
          <select
            aria-label="Voice it belongs to"
            value={voiceId() ?? ""}
            onChange={(e) => setNewVoiceId(e.currentTarget.value)}
            class={inputClass}
          >
            <For each={props.voices} keyed={(voice) => voice.id}>
              {(voice) => (
                <option value={voice().id} selected={voiceId() === voice().id}>
                  Belongs to: {voiceLabel(voice(), props.voices)}
                </option>
              )}
            </For>
          </select>
        </Show>
      </Show>

      <Show when={type() === "enum"}>
        <PresenceField place={place("enumValues")} presence={props.presence} onPlace={props.onPlace}>
          <input
            type="text"
            aria-label="Allowed enum values"
            value={shownEnumRaw()}
            onInput={(e) => setEnumRaw(e.currentTarget.value)}
            placeholder="comma-separated values (e.g. calm, tense, hostile)"
            class={inputClass}
          />
        </PresenceField>
      </Show>

      <PresenceField place={place("description")} presence={props.presence} onPlace={props.onPlace}>
        <input
          type="text"
          aria-label="Description"
          value={description() ?? props.variable?.description ?? ""}
          onInput={(e) => setDescription(e.currentTarget.value)}
          placeholder="What it remembers (optional)"
          class={inputClass}
        />
      </PresenceField>

      <Show when={scope() === "conversation"}>
        <PresenceField place={place("autoReset")} presence={props.presence} onPlace={props.onPlace}>
          <label class="flex items-center gap-2 font-mono text-sm text-bone-200" title="Off: the value lasts for the whole playthrough">
            <input
              type="checkbox"
              checked={autoReset() ?? props.variable?.autoReset ?? false}
              onChange={(e) => setAutoReset(e.currentTarget.checked)}
            />
            Auto-reset each time the Conversation starts
          </label>
        </PresenceField>
      </Show>

      <div class="flex items-center gap-1.5">
        <span class="font-mono text-sm text-bone-300 uppercase">Default</span>
        <PresenceField place={place("defaultValue")} presence={props.presence} onPlace={props.onPlace} class="min-w-0 flex-1">
          <Show
            when={type() === "boolean" ? ["true", "false"] : enumValues()}
            fallback={
              <input
                aria-label="Default value"
                type={type() === "number" ? "number" : "text"}
                step="any"
                value={String(defaultValue() ?? shownDefault())}
                onInput={(e) => setDefaultValue(e.currentTarget.value)}
                class={inputClass}
              />
            }
          >
            {(choices) => (
              <select
                aria-label="Default value"
                value={String(shownDefault())}
                onChange={(e) => setDefaultValue(e.currentTarget.value)}
                class={inputClass}
              >
                <For each={choices()}>
                  {(choice) => <option value={choice} selected={String(shownDefault()) === choice}>{choice}</option>}
                </For>
              </select>
            )}
          </Show>
        </PresenceField>
        <button
          type="button"
          class="rounded-[2px] bg-intellect-400/25 px-3 py-1 font-mono text-sm font-medium text-intellect-400 hover:bg-intellect-400/35 disabled:opacity-40"
          disabled={task.busy()}
          onClick={() => void save()}
        >
          {props.variable ? "Save" : "Create"}
        </button>
      </div>
      <ErrorNote message={task.status()?.kind === "error" ? task.status()!.text : ""} />
    </div>
  );
}
