import { For, Show } from "solid-js";
import { Link2 } from "@lucide/solid";
import type { Place, Presence } from "~/backend/conversation";
import type { ConversationGraph } from "~/domain/schema";
import { PresenceField } from "./PresenceField";

interface PassageSelectProps {
  graph: ConversationGraph;
  /** The Passage that the link is in, if it's in one. */
  from?: string;
  /** When it can't end the Conversation, as it hasn't begun yet. */
  mustLead?: boolean;
  /** What null stands for, when that's not ending the Conversation. */
  noneLabel?: string;
  /** For screen readers. */
  label: string;
  /** Null when it ends the Conversation. Undefined when someone still has to choose. */
  value: string | null | undefined;
  onChange: (targetId: string | null) => void;
  onSelectNode: (nodeId: string) => void;
  place: Place | undefined;
  presence: ReadonlyArray<Presence>;
  onPlace: (place: Place | undefined) => void;
}

/** Stands for ending the Conversation, as no Passage has this id. */
const END = "end";

/** Where a Response Option, an outcome of its Check, or the start of a Conversation leads. */
export function PassageSelect(props: PassageSelectProps) {
  return (
    <div class="flex items-center gap-2">
      <span class="inline-flex shrink-0 items-center gap-1 font-mono text-sm text-bone-400 uppercase">
        <Link2 class="h-3 w-3" />
        Link
      </span>
      <PresenceField place={props.place} presence={props.presence} onPlace={props.onPlace} class="min-w-0 flex-1">
        <select
          aria-label={props.label}
          value={props.value === undefined ? "" : props.value ?? END}
          onChange={(e) => props.onChange(e.currentTarget.value === END ? null : e.currentTarget.value)}
          class={`w-full rounded-[2px] border bg-ink-900 px-2 py-1 font-mono text-sm text-bone-200 outline-none focus:border-brass-400/70 ${
            props.value === undefined ? "border-vermilion-400/60" : "border-bone-300/16"
          }`}
        >
          <Show when={props.value === undefined}>
            <option value="" selected disabled>— Choose where this leads —</option>
          </Show>
          <Show when={!props.mustLead}>
            <option value={END} selected={props.value === null}>
              {props.noneLabel ?? "— None (end conversation) —"}
            </option>
          </Show>
          <Show when={props.graph.deletedPassages.find((passage) => passage.id === props.value)}>
            {(target) => (
              <option value={target().id} selected>
                {target().title || "Untitled Passage"} (deleted)
              </option>
            )}
          </Show>
          <For each={props.graph.nodes} keyed={(target) => target.id}>
            {(target) => (
              <option
                value={target().id}
                selected={props.value === target().id}
              >
                {target().title || "Untitled Passage"}{target().id === props.from ? " (this Passage)" : ""}
              </option>
            )}
          </For>
        </select>
      </PresenceField>
      <Show when={props.value !== props.from && props.graph.nodes.some((node) => node.id === props.value) && props.value}>
        {(tid) => (
          <button
            type="button"
            class="shrink-0 rounded-[2px] border border-bone-300/15 px-1.5 py-1 font-mono text-sm text-bone-300 hover:border-brass-400/50 hover:text-brass-400"
            title="Jump to linked passage"
            onClick={() => props.onSelectNode(tid())}
          >
            Go
          </button>
        )}
      </Show>
    </div>
  );
}
