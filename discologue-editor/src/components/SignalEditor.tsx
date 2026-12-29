import { For, Show } from "solid-js";
import { Plus, Radio, X } from "@lucide/solid";
import { type Signal, type SignalField, type StateValue, MAX_LABEL_LENGTH, createId } from "~/domain/schema";
import { SIGNAL_PRESETS } from "~/domain/seed";

interface SignalEditorProps {
  signals: ReadonlyArray<Signal>;
  onChange: (update: (signals: ReadonlyArray<Signal>) => ReadonlyArray<Signal>) => void;
}

const FIELD_TYPES = { string: "text", number: "number", boolean: "true/false" } as const;
type FieldType = keyof typeof FIELD_TYPES;

function convert(value: StateValue, type: FieldType): StateValue {
  switch (type) {
    case "string": return String(value);
    case "number": return Number(value) || 0;
    case "boolean": return value === true || value === "true";
  }
}

/** The Signals a Response Option sends, and the named fields each of them carries. */
export function SignalEditor(props: SignalEditorProps) {
  const add = (signal: Omit<Signal, "id">) =>
    props.onChange((signals) => [...signals, { ...signal, id: createId("sig") }]);
  const update = (id: string, change: (signal: Signal) => Signal) =>
    props.onChange((signals) => signals.map((signal) => (signal.id === id ? change(signal) : signal)));
  const updateFields = (id: string, change: (fields: ReadonlyArray<SignalField>) => ReadonlyArray<SignalField>) =>
    update(id, (signal) => ({ ...signal, fields: change(signal.fields) }));
  const updateField = (id: string, position: number, change: Partial<SignalField>) =>
    updateFields(id, (fields) => fields.map((field, i) => (i === position ? { ...field, ...change } : field)));

  const inputClass =
    "min-w-0 rounded-[2px] border border-bone-300/15 bg-ink-950 px-1.5 py-1 font-mono text-sm outline-none focus:border-brass-400";

  return (
    <div class="space-y-1.5 border-t border-bone-300/10 pt-2">
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span class="inline-flex items-center gap-1 font-mono text-sm text-brass-400 uppercase">
          <Radio class="h-3 w-3" />
          Signals
        </span>
        <div class="flex items-center gap-1.5">
          <select
            aria-label="Add a Signal from an example"
            value=""
            onChange={(e) => {
              const preset = SIGNAL_PRESETS.find((each) => each.name === e.currentTarget.value);
              if (preset) add(preset);
              e.currentTarget.value = "";
            }}
            class="rounded-[2px] border border-brass-400/25 bg-ink-900 px-1 py-1 font-mono text-sm text-brass-400 outline-none"
          >
            <option value="">+ preset…</option>
            <For each={SIGNAL_PRESETS}>{(preset) => <option value={preset.name}>{preset.name}</option>}</For>
          </select>
          <button
            type="button"
            class="font-mono text-sm text-brass-400 hover:underline"
            onClick={() => add({ name: "", fields: [] })}
          >
            + signal
          </button>
        </div>
      </div>

      <For each={props.signals} keyed={(signal) => signal.id}>
        {(signal) => (
          <div class="space-y-1 rounded-[2px] border border-brass-400/18 bg-ink-900/90 p-1.5">
            <div class="flex items-center gap-1">
              <input
                type="text"
                maxlength={MAX_LABEL_LENGTH}
                aria-label="Signal name"
                value={signal().name}
                onInput={(e) => {
                  const name = e.currentTarget.value;
                  update(signal().id, (current) => ({ ...current, name }));
                }}
                placeholder="signal.name"
                class={`${inputClass} flex-1 text-brass-400`}
              />
              <button
                type="button"
                class="inline-flex shrink-0 items-center gap-0.5 px-1 font-mono text-sm text-bone-300 hover:text-brass-400"
                onClick={() => updateFields(signal().id, (fields) => [...fields, { name: "", value: "" }])}
              >
                <Plus class="h-3 w-3" />
                field
              </button>
              <button
                type="button"
                class="p-0.5 text-bone-400 hover:text-vermilion-400"
                aria-label="Remove Signal"
                onClick={() => {
                  const { id } = signal();
                  props.onChange((signals) => signals.filter((each) => each.id !== id));
                }}
              >
                <X class="h-3 w-3" />
              </button>
            </div>
            <For each={signal().fields} keyed={false}>
              {(field, position) => (
                <div class="flex items-center gap-1 pl-3">
                  <input
                    type="text"
                    maxlength={MAX_LABEL_LENGTH}
                    aria-label="Field name"
                    value={field().name}
                    onInput={(e) => updateField(signal().id, position, { name: e.currentTarget.value })}
                    placeholder="field"
                    class={`${inputClass} flex-1 text-bone-200`}
                  />
                  <select
                    aria-label="Field type"
                    value={typeof field().value}
                    onChange={(e) =>
                      updateField(signal().id, position, {
                        value: convert(field().value, e.currentTarget.value as FieldType),
                      })}
                    class={`${inputClass} text-bone-300`}
                  >
                    <For each={Object.entries(FIELD_TYPES)}>
                      {([type, label]) => <option value={type} selected={typeof field().value === type}>{label}</option>}
                    </For>
                  </select>
                  <Show
                    when={typeof field().value === "boolean"}
                    fallback={
                      <input
                        aria-label="Field value"
                        maxlength={MAX_LABEL_LENGTH}
                        type={typeof field().value === "number" ? "number" : "text"}
                        step="any"
                        value={String(field().value)}
                        onInput={(e) => {
                          const type = typeof field().value as FieldType;
                          // Halfway through typing a number, like "-", there isn't one yet.
                          if (type === "number" && e.currentTarget.value === "") return;
                          updateField(signal().id, position, { value: convert(e.currentTarget.value, type) });
                        }}
                        placeholder="value"
                        class={`${inputClass} flex-1 text-bone-100`}
                      />
                    }
                  >
                    <select
                      aria-label="Field value"
                      value={String(field().value)}
                      onChange={(e) => updateField(signal().id, position, { value: e.currentTarget.value === "true" })}
                      class={`${inputClass} flex-1 text-bone-100`}
                    >
                      <option value="true" selected={field().value === true}>true</option>
                      <option value="false" selected={field().value === false}>false</option>
                    </select>
                  </Show>
                  <button
                    type="button"
                    class="p-0.5 text-bone-400 hover:text-vermilion-400"
                    aria-label="Remove field"
                    onClick={() => updateFields(signal().id, (fields) => fields.filter((_, i) => i !== position))}
                  >
                    <X class="h-3 w-3" />
                  </button>
                </div>
              )}
            </For>
          </div>
        )}
      </For>
    </div>
  );
}
