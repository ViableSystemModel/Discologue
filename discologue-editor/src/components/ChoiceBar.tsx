import { type Component, For } from "solid-js";

interface ChoiceBarProps<Value> {
  /** For screen readers. */
  label: string;
  choices: ReadonlyArray<{ value: Value; label: string; icon?: Component<{ class?: string }>; meaning: string }>;
  value: Value;
  onChange: (value: Value) => void;
}

/** A few choices beside each other, and what the current one means. */
export function ChoiceBar<Value extends string | boolean>(props: ChoiceBarProps<Value>) {
  return (
    <>
      <div
        role="group"
        aria-label={props.label}
        class="flex overflow-hidden rounded-[2px] border border-bone-300/25 bg-ink-950"
      >
        <For each={props.choices}>
          {(choice) => (
            <button
              type="button"
              aria-pressed={props.value === choice.value ? "true" : "false"}
              class={`inline-flex items-center gap-1 px-2 py-0.5 font-mono text-sm transition max-[720px]:min-h-10 ${
                props.value === choice.value ? "bg-bone-100/15 text-bone-100" : "text-bone-400 hover:text-bone-200"
              }`}
              onClick={() => props.onChange(choice.value)}
            >
              {choice.icon && <choice.icon class="h-3 w-3" />}
              {choice.label}
            </button>
          )}
        </For>
      </div>
      <span class="text-sm text-bone-400">{props.choices.find((choice) => choice.value === props.value)?.meaning}</span>
    </>
  );
}
