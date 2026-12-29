import { createSignal, Show } from "solid-js";
import { Code } from "@lucide/solid";
import { createTask } from "~/lib/task";
import { ErrorNote } from "./StatusNote";

interface ConversationIdentifierProps {
  identifier: string;
  canWrite: boolean;
  onChange: (identifier: string) => Promise<void>;
}

/** What game code calls the Conversation. Saved when the person says so, as code may rely on it. */
export function ConversationIdentifier(props: ConversationIdentifierProps) {
  /** Only what the person is typing. Until then, it follows what others change. */
  const [typed, setTyped] = createSignal<string>();
  const task = createTask();
  const isChanged = () => typed() !== undefined && typed()!.trim() !== props.identifier;

  const save = async (e: SubmitEvent) => {
    e.preventDefault();
    const next = typed();
    if (next === undefined || !isChanged()) return;
    if (await task.run(() => props.onChange(next), "Saved.")) setTyped(undefined);
  };

  return (
    <form
      class="space-y-1.5 rounded-[2px] border border-bone-300/15 bg-ink-950/60 px-3 py-2"
      onSubmit={(e) => void save(e)}
    >
      <div class="flex items-center gap-2">
        <label
          for="conversation-identifier"
          class="inline-flex shrink-0 items-center gap-1.5 font-mono text-sm text-bone-400"
          title="What game code calls this Conversation. It stays the same when the Conversation is renamed."
        >
          <Code class="h-3.5 w-3.5" />
          In code
        </label>
        <input
          id="conversation-identifier"
          type="text"
          spellcheck="false"
          autocapitalize="off"
          readonly={!props.canWrite}
          value={typed() ?? props.identifier}
          onInput={(e) => setTyped(e.currentTarget.value)}
          class="min-w-0 flex-1 rounded-[2px] border border-bone-300/20 bg-ink-950 px-2 py-1 font-mono text-sm text-bone-100 outline-none read-only:border-transparent read-only:bg-transparent focus:border-intellect-400"
        />
        <Show when={props.canWrite && isChanged()}>
          <button
            type="submit"
            disabled={task.busy()}
            class="shrink-0 font-mono text-sm text-intellect-400 hover:underline disabled:opacity-40"
          >
            Save
          </button>
          <button
            type="button"
            class="shrink-0 font-mono text-sm text-bone-300 hover:text-bone-100"
            onClick={() => {
              setTyped(undefined);
              task.clear();
            }}
          >
            Cancel
          </button>
        </Show>
      </div>
      <Show when={isChanged()}>
        <p class="text-sm text-bone-400">Game code that uses “{props.identifier}” has to change along with it.</p>
      </Show>
      <ErrorNote message={task.status()?.kind === "error" ? task.status()!.text : ""} />
    </form>
  );
}
