import { createSignal, For, Show } from "solid-js";
import { Share2 } from "@lucide/solid";
import type { MyConversation, MyTeam } from "~/spacetime_bindings/types";
import { StatusNote } from "~/components/StatusNote";
import { createTask } from "~/lib/task";
import type { useWorkspace } from "~/lib/workspace";

type ShareControlProps = {
  conversation: MyConversation;
  workspace: ReturnType<typeof useWorkspace>;
};

/** Chooses which other Teams in the Game can access a Conversation. */
export function ShareControl(props: ShareControlProps) {
  const [open, setOpen] = createSignal(false);
  const task = createTask();
  const otherTeams = () =>
    props.workspace.teams().filter(
      (team) => team.gameId === props.conversation.gameId && team.teamId !== props.conversation.teamId,
    );
  const levelFor = (team: MyTeam) =>
    props.conversation.sharedWith.find((shared) => shared.teamId === team.teamId)?.access.tag ?? "None";

  const change = async (team: MyTeam, select: HTMLSelectElement) => {
    const level = select.value;
    const { conversationId } = props.conversation;
    const { teamId } = team;
    const worked = await task.run(
      () =>
        props.workspace.run((server) =>
          level === "Read" || level === "Write"
            ? server.shareConversation({ conversationId, teamId, access: { tag: level } })
            : server.unshareConversation({ conversationId, teamId }),
        ),
      level === "None" ? `No longer shared with ${team.name}.` : `Shared with ${team.name}.`,
    );
    if (!worked) select.value = levelFor(team);
  };

  return (
    <Show when={props.conversation.canShare}>
      <div class="flex flex-col gap-2">
        <button
          type="button"
          aria-expanded={open() ? "true" : "false"}
          onClick={() => setOpen((shown) => !shown)}
          class="inline-flex w-fit items-center gap-1.5 font-mono text-xs text-brass-400 transition hover:underline"
        >
          <Share2 class="h-3.5 w-3.5" />
          {props.conversation.sharedWith.length > 0
            ? `Shared with ${props.conversation.sharedWith.length} other Team${props.conversation.sharedWith.length === 1 ? "" : "s"}`
            : "Share with another Team"}
        </button>
        <Show when={open()}>
          <Show
            when={otherTeams().length > 0}
            fallback={<p class="text-sm text-bone-400">There are no other Teams in this Game yet.</p>}
          >
            <ul class="flex flex-col gap-1.5">
              <For each={otherTeams()} keyed={(team) => team.teamId}>
                {(team) => (
                  <li class="flex items-center justify-between gap-3">
                    <span class="truncate text-sm text-bone-200">{team().name}</span>
                    <select
                      aria-label={`Access for ${team().name}`}
                      disabled={!props.workspace.ready() || task.busy()}
                      onChange={(e) => void change(team(), e.currentTarget)}
                      class="h-8 rounded-[2px] border border-bone-300/25 bg-ink-900 px-2 font-mono text-xs text-bone-100 outline-none focus:border-brass-400/65 disabled:opacity-50"
                    >
                      <For each={["None", "Read", "Write"]}>
                        {(level) => (
                          <option value={level} selected={levelFor(team()) === level}>
                            {level === "None" ? "Not shared" : level}
                          </option>
                        )}
                      </For>
                    </select>
                  </li>
                )}
              </For>
            </ul>
          </Show>
          <StatusNote status={task.status()} />
        </Show>
      </div>
    </Show>
  );
}
