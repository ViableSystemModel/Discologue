import { Show } from "solid-js";
import { ArrowDown, ArrowUp, Trash2 } from "@lucide/solid";

interface OrderButtonsProps {
  /** What it's called in the middle of a sentence, for screen readers. */
  name: string;
  index: number;
  count: number;
  onMove: (by: -1 | 1) => void;
  onRemove: () => void;
}

const BUTTON = "rounded-[2px] p-1 text-bone-400 hover:bg-ink-800 pointer-coarse:p-2.5";

/** Moves something in a list up or down, or takes it out. */
export function OrderButtons(props: OrderButtonsProps) {
  return (
    <>
      <Show when={props.count > 1}>
        <button
          type="button"
          class={`${BUTTON} hover:text-bone-100 disabled:opacity-30`}
          disabled={props.index === 0}
          onClick={() => props.onMove(-1)}
          title="Move up" aria-label={`Move ${props.name} up`}
        >
          <ArrowUp class="h-3 w-3" />
        </button>
        <button
          type="button"
          class={`${BUTTON} hover:text-bone-100 disabled:opacity-30`}
          disabled={props.index === props.count - 1}
          onClick={() => props.onMove(1)}
          title="Move down" aria-label={`Move ${props.name} down`}
        >
          <ArrowDown class="h-3 w-3" />
        </button>
      </Show>
      <button
        type="button"
        class={`${BUTTON} hover:text-vermilion-400`}
        onClick={() => props.onRemove()}
        title={`Remove ${props.name}`} aria-label={`Remove ${props.name}`}
      >
        <Trash2 class="h-3 w-3" />
      </button>
    </>
  );
}

/** The list with one of them a place further up or down, if there is one. */
export function movedBy<Item extends { readonly id: string }>(items: ReadonlyArray<Item>, id: string, by: -1 | 1): ReadonlyArray<Item> {
  const from = items.findIndex((item) => item.id === id);
  const to = from + by;
  if (from === -1 || to < 0 || to >= items.length) return items;
  const next = [...items];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}
