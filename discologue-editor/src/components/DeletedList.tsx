import { For, Show } from "solid-js";
import { createTask } from "~/lib/task";
import { ErrorNote } from "./StatusNote";

interface DeletedListProps {
  items: ReadonlyArray<{ id: string; name: string }>;
  onRestore: (id: string) => Promise<void>;
}

/** What was deleted, folded away until someone wants it back. */
export function DeletedList(props: DeletedListProps) {
  const task = createTask();
  return (
    <Show when={props.items.length > 0}>
      <details class="rounded-[2px] border border-bone-300/15 bg-ink-950/60">
        <summary class="cursor-pointer px-3 py-1.5 font-mono text-sm text-bone-400 hover:text-bone-200">
          Deleted ({props.items.length})
        </summary>
        <ul class="divide-y divide-bone-300/12 border-t border-bone-300/12">
          <For each={props.items} keyed={(item) => item.id}>
            {(item) => (
              <li class="flex items-center justify-between gap-2 px-3 py-1.5">
                <span class="truncate font-mono text-sm text-bone-300">{item().name}</span>
                <button
                  type="button"
                  class="shrink-0 font-mono text-sm text-brass-400 hover:underline disabled:opacity-40"
                  aria-label={`Restore ${item().name}`}
                  disabled={task.busy()}
                  onClick={() => void task.run(() => props.onRestore(item().id), "Restored.")}
                >
                  Restore
                </button>
              </li>
            )}
          </For>
        </ul>
        <ErrorNote message={task.status()?.kind === "error" ? task.status()!.text : ""} />
      </details>
    </Show>
  );
}
