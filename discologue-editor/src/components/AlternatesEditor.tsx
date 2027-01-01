import { createMemo, For, Show } from "solid-js";
import { Plus } from "@lucide/solid";
import { Textarea } from "~/components/ui/textarea";
import type { Place, Presence } from "~/backend/conversation";
import { type Alternate, type DamagedText, type PassageNode, type References, DAMAGED_TEXT_HINT, MAX_TEXT_LENGTH, newStoredId } from "~/domain/schema";
import { followText } from "~/lib/follow-text";
import { ConditionBuilder } from "./ConditionBuilder";
import { OrderButtons, movedBy } from "./OrderButtons";
import { PresenceField } from "./PresenceField";

interface AlternatesEditorProps {
  passage: PassageNode;
  known: References;
  damaged: ReadonlyArray<DamagedText>;
  canWrite: boolean;
  onChange: (change: (alternates: ReadonlyArray<Alternate>) => ReadonlyArray<Alternate>) => void;
  placeOf: (field: string) => Place | undefined;
  presence: ReadonlyArray<Presence>;
  onPlace: (place: Place | undefined) => void;
}

/** The server refuses more. */
const MAX_ALTERNATES = 50;

/** Other versions of a Passage's text, each for when its Condition is met. */
export function AlternatesEditor(props: AlternatesEditorProps) {
  const alternates = createMemo(() => props.passage.alternates ?? []);
  const update = (id: string, change: Partial<Alternate>) =>
    props.onChange((all) => all.map((each) => (each.id === id ? { ...each, ...change } : each)));

  return (
    <section aria-label="Alternates" class="mt-2 space-y-2.5">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <span class="font-mono text-sm tracking-[0.1em] text-bone-300 uppercase">Alternates</span>
          <Show when={alternates().length > 0}>
            <span class="rounded-[2px] bg-ink-800 px-1.5 py-1 font-mono text-sm text-bone-300">{alternates().length}</span>
          </Show>
        </div>
        <Show when={props.canWrite && alternates().length < MAX_ALTERNATES}>
          <button
            type="button"
            class="inline-flex items-center gap-1 rounded-[2px] border border-brass-400/40 bg-brass-500/15 px-2 py-1 font-mono text-sm font-medium text-brass-400 transition hover:bg-brass-500/25 pointer-coarse:min-h-10"
            onClick={() => props.onChange((all) => [...all, { id: newStoredId(), text: "" }])}
          >
            <Plus class="h-3 w-3" />
            Add Alternate
          </button>
        </Show>
      </div>
      <p class="text-sm leading-relaxed text-bone-400">
        {alternates().length > 0
          ? "Checked from the top each time players get here. The first whose Condition is met replaces the Passage Text."
          : "Other versions of the Passage Text, for when a Condition is met."}
      </p>

      <For each={alternates()} keyed={(alternate) => alternate.id}>
        {(alternate, index) => {
          let textArea: HTMLTextAreaElement | undefined;
          followText(() => textArea, () => alternate().text);
          const place = (field: string) => props.placeOf(`alternate/${alternate().id}/${field}`);
          return (
            <div class="space-y-2 rounded-[2px] border border-bone-300/16 bg-ink-950/80 p-2.5">
              <div class="flex items-center justify-between gap-2">
                <span class="font-mono text-sm font-semibold tracking-wider text-violet-400 uppercase">Alternate {index() + 1}</span>
                <div class="flex items-center gap-0.5">
                  <OrderButtons
                    name={`Alternate ${index() + 1}`}
                    index={index()}
                    count={alternates().length}
                    onMove={(by) => props.onChange((all) => movedBy(all, alternate().id, by))}
                    onRemove={() => props.onChange((all) => all.filter((each) => each.id !== alternate().id))}
                  />
                </div>
              </div>
              <PresenceField place={place("condition")} presence={props.presence} onPlace={props.onPlace}>
                <ConditionBuilder
                  condition={alternate().condition}
                  known={props.known}
                  onChange={(condition) => update(alternate().id, { condition })}
                />
              </PresenceField>
              <Show when={!alternate().condition}>
                <p class="text-sm text-vermilion-400">Players never see it without a Condition.</p>
              </Show>
              <PresenceField place={place("text")} presence={props.presence} onPlace={props.onPlace}>
                <Textarea
                  ref={textArea}
                  rows={3}
                  maxlength={MAX_TEXT_LENGTH}
                  aria-label={`Text of Alternate ${index() + 1}`}
                  onInput={(e) => update(alternate().id, { text: e.currentTarget.value })}
                  placeholder="What is said instead…"
                  class="w-full resize-y rounded-[2px] border border-bone-300/16 bg-ink-900 px-2 py-1.5 font-serif text-[19px] leading-[1.55] text-bone-100 outline-none focus:border-brass-400/70"
                />
              </PresenceField>
              <Show when={props.damaged.some((each) => each.of === "alternate" && each.id === alternate().id)}>
                <p class="text-sm text-vermilion-400">Part of this text {DAMAGED_TEXT_HINT}</p>
              </Show>
            </div>
          );
        }}
      </For>
    </section>
  );
}
