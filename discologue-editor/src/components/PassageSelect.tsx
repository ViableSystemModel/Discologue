import { For, Show } from "solid-js";
import { Link2 } from "@lucide/solid";
import type { Place, Presence } from "~/backend/conversation";
import type { ConversationGraph } from "~/domain/schema";
import { PresenceField } from "./PresenceField";

interface PassageSelectProps {
  graph: ConversationGraph;
  /** The Passage that the link is in. */
  from: string;
  /** For screen readers. */
  label: string;
  /** Null when it ends the Conversation. */
  value: string | null;
  onChange: (targetId: string | null) => void;
  onSelectNode: (nodeId: string) => void;
  place: Place | undefined;
  presence: ReadonlyArray<Presence>;
  onPlace: (place: Place | undefined) => void;
}

/** Where a Response Option or an outcome of its Skill Check leads. */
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
          value={props.value ?? ""}
          onChange={(e) => props.onChange(e.currentTarget.value || null)}
          class="w-full rounded-[2px] border border-bone-300/16 bg-ink-900 px-2 py-1 font-mono text-sm text-bone-200 outline-none focus:border-brass-400/70"
        >
          <option value="" selected={!props.value}>
            — None (end conversation) —
          </option>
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
