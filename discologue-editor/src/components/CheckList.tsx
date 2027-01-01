import { For, Show } from "solid-js";
import { Lock, LockOpen } from "@lucide/solid";
import { type ConversationGraph, CHECK_OUTCOME_LABELS, checksOf, outcomeOf, voiceOf } from "~/domain/schema";
import type { State } from "~/playtest/module";

interface CheckListProps {
  graph: Pick<ConversationGraph, "nodes" | "voices">;
  /** As it is in the playtest. */
  state: Pick<State, "results" | "locked">;
  onSetLocked: (checkId: string, locked: boolean) => void;
}

/** The Checks of a Conversation, how they went in the playtest, and their Check Locks. */
export function CheckList(props: CheckListProps) {
  return (
    <ul class="divide-y divide-bone-300/12">
      <For each={checksOf(props.graph.nodes)} keyed={(check) => check.id}>
        {(check) => {
          const isLocked = () => props.state.locked.includes(check().id);
          const result = () => props.state.results[check().id];
          return (
            <li class="flex items-center gap-2 px-3 py-2">
              <div class="min-w-0 flex-1">
                <p class="truncate font-mono text-sm text-bone-100" title={check().code}>{check().code}</p>
                <p class="truncate text-sm text-bone-400">
                  {[voiceOf(check(), props.graph.voices)?.name, CHECK_OUTCOME_LABELS[outcomeOf(result())], check().onceOnly && (result() === undefined ? "Once Only" : "Used up"), check().secret && "Secret"].filter(Boolean).join(" · ")}
                </p>
              </div>
              <button
                type="button"
                aria-label={`Check Lock of ${check().code}`}
                aria-pressed={isLocked() ? "true" : "false"}
                title={isLocked() ? "Unlock it, so that it can be attempted" : "Lock it, so that it can't be attempted"}
                class={`inline-flex w-28 shrink-0 items-center justify-center gap-1.5 rounded-[2px] border px-2 py-1 font-mono text-sm transition max-[720px]:min-h-10 ${
                  isLocked()
                    ? "border-violet-400/50 bg-violet-400/15 text-violet-400"
                    : "border-bone-400/25 bg-ink-900 text-bone-300 hover:text-bone-100"
                }`}
                onClick={() => props.onSetLocked(check().id, !isLocked())}
              >
                <Show when={isLocked()} fallback={<LockOpen class="h-3.5 w-3.5" />}><Lock class="h-3.5 w-3.5" /></Show>
                {isLocked() ? "Locked" : "Unlocked"}
              </button>
            </li>
          );
        }}
      </For>
    </ul>
  );
}
